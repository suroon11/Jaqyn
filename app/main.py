"""Jaqyn — одно приложение: API + экраны гостя, хозяина, МЧС и рейнджера.

Запуск:  uvicorn app.main:app --host 0.0.0.0 --port 8000
"""
from typing import Optional
import asyncio
import io
import json
import logging
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

import segno
from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse, PlainTextResponse, Response, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import db, services, telegram
from .db import now

log = logging.getLogger("jaqyn")
logging.basicConfig(level=logging.INFO)

DEMO = os.environ.get("JAQYN_DEMO", "1") == "1"
# Сколько ждать после «опаздывает», прежде чем поднять тревогу.
ALARM_GRACE = int(os.environ.get("JAQYN_ALARM_GRACE", "60" if DEMO else "1800"))
CHECK_EVERY = float(os.environ.get("JAQYN_CHECK_EVERY", "3"))
GATEWAY_KEY = os.environ.get("JAQYN_GATEWAY_KEY", "demo-gateway-key")
RESCUE_PIN = os.environ.get("JAQYN_RESCUE_PIN", "112")
BAND_PRICE = 2000
# Ссылка на APK (GitHub Releases): https://github.com/<владелец>/<репо>/releases/latest/download/jaqyn.apk
APK_URL = os.environ.get("JAQYN_APK_URL", "").strip()
STATIC = Path(__file__).resolve().parent.parent / "static"
ACTIVE = ("active", "late", "alarm", "sos")

STATUS_RU = {"active": "в пути", "late": "опаздывает", "alarm": "тревога", "sos": "SOS", "returned": "вернулся"}


# ================================================================ живые обновления (SSE)
class Broker:
    def __init__(self):
        self.subs: list[tuple[asyncio.Queue, str]] = []

    def subscribe(self, scope: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        self.subs.append((q, scope))
        return q

    def unsubscribe(self, q):
        self.subs = [(x, s) for x, s in self.subs if x is not q]

    def publish(self, kind: str, host_id: Optional[int], data: Optional[dict] = None):
        msg = json.dumps({"kind": kind, "host_id": host_id, **(data or {})}, ensure_ascii=False)
        for q, scope in self.subs:
            if scope == "rescue" or scope == f"host:{host_id}":
                try:
                    q.put_nowait(msg)
                except asyncio.QueueFull:
                    pass


broker = Broker()


def add_event(trip_id, host_id, kind, message, lat=None, lon=None):
    db.ex("INSERT INTO events(trip_id,host_id,kind,message,lat,lon,created_at) VALUES(?,?,?,?,?,?,?)",
          (trip_id, host_id, kind, message, lat, lon, now()))
    broker.publish("event", host_id, {"trip_id": trip_id, "event": kind, "message": message})


# ================================================================ представление поездки
def trip_view(t: dict, private: bool = True) -> dict:
    g = db.q1("SELECT * FROM guests WHERE id=?", (t["guest_id"],))
    h = db.q1("SELECT id,code,name,village,phone FROM hosts WHERE id=?", (t["host_id"],))
    r = services.ROUTES[t["route_id"]]
    band = db.q1("SELECT * FROM bands WHERE id=?", (t["band_id"],)) if t["band_id"] else None
    v = {
        "id": t["id"], "status": t["status"], "status_ru": STATUS_RU.get(t["status"], t["status"]),
        "route": {k: r[k] for k in ("id", "name", "name_en", "name_zh", "name_hi", "hours", "risk", "signal", "path")},
        "group_size": t["group_size"], "start_at": t["start_at"], "expected_return": t["expected_return"],
        "returned_at": t["returned_at"], "band": band, "last_lat": t["last_lat"], "last_lon": t["last_lon"],
        "last_seen": t["last_seen"], "paid": bool(t["paid"]), "amount": t["amount"], "pay_method": t["pay_method"],
        "eqonaq_ref": t["eqonaq_ref"], "mchs_ref": t["mchs_ref"], "rescue_ack": bool(t["rescue_ack"]),
        "host": h,
        "guest": {"full_name": g["full_name"], "country": g["country"], "lang": g["lang"]},
    }
    if private:
        v["guest"].update({k: g[k] for k in ("passport_no", "birth_date", "sex", "phone", "emergency_contact", "medical")})
    return v


def get_trip(trip_id: int) -> dict:
    t = db.q1("SELECT * FROM trips WHERE id=?", (trip_id,))
    if not t:
        raise HTTPException(404, "поездка не найдена")
    return t


def set_status(t: dict, status: str, message: str, kind: Optional[str] = None, **extra):
    sets = ", ".join(["status=?"] + [f"{k}=?" for k in extra])
    db.ex(f"UPDATE trips SET {sets} WHERE id=?", (status, *extra.values(), t["id"]))
    add_event(t["id"], t["host_id"], kind or status, message, extra.get("last_lat"), extra.get("last_lon"))
    broker.publish("trip", t["host_id"], {"trip_id": t["id"], "status": status})


def who(t: dict) -> str:
    g = db.q1("SELECT full_name,country FROM guests WHERE id=?", (t["guest_id"],))
    return f"{g['full_name']} ({g['country'] or '—'}), {services.ROUTES[t['route_id']]['name']}"


# ================================================================ проверка опозданий
async def watchdog():
    while True:
        try:
            await check_overdue()
        except Exception:
            log.exception("watchdog")
        await asyncio.sleep(CHECK_EVERY)


async def check_overdue(at: Optional[int] = None):
    at = at or now()
    for t in db.q("SELECT * FROM trips WHERE status='active' AND expected_return < ?", (at,)):
        set_status(t, "late", f"Не вернулся к сроку: {who(t)}")
        await telegram.notify_host(t["host_id"], f"⚠️ Опаздывает: {who(t)}. Свяжитесь с гостем.")
    for t in db.q("SELECT * FROM trips WHERE status='late' AND expected_return < ?", (at - ALARM_GRACE,)):
        set_status(t, "alarm", f"Тревога: {who(t)} не вернулся, МЧС уведомлено")
        text = f"🚨 Тревога Jaqyn: {who(t)} не вернулся вовремя."
        await telegram.notify_host(t["host_id"], text)
        await telegram.notify_rescue(text)


# ================================================================ демо-данные
def seed():
    if db.q1("SELECT id FROM hosts"):
        return
    hid = db.ex("INSERT INTO hosts(code,name,village,phone,pin) VALUES(?,?,?,?,?)",
                ("saty1", "Гостевой дом «Саты»", "Саты", "+7 700 000 00 00", "1234"))
    for b, bat in (("0042", 78), ("0043", 91), ("0044", 64)):
        db.ex("INSERT INTO bands(id,host_id,battery) VALUES(?,?,?)", (b, hid, bat))
    demo = [
        ("Anna Keller", "Германия", "en", "kolsai3", 2, 5 * 3600, None),
        ("Aarav Sharma", "Индия", "hi", "kolsai2", 1, 3 * 3600, None),
        ("Jonas Meyer", "Германия", "en", "kolsai1", 1, -1800, "returned"),
    ]
    t0 = now()
    for name, country, lang, route, size, ret, st in demo:
        gid = db.ex("INSERT INTO guests(full_name,country,lang,passport_no,created_at) VALUES(?,?,?,?,?)",
                    (name, country, lang, "DEMO" + str(secrets.randbelow(10**6)).zfill(6), t0))
        db.ex("""INSERT INTO trips(host_id,guest_id,route_id,group_size,status,start_at,expected_return,returned_at,
                 paid,pay_method,amount,eqonaq_ref,mchs_ref,token,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
              (hid, gid, route, size, st or "active", t0 - 2 * 3600, t0 + ret, t0 if st else None, 1, "card",
               865 * size, services._ref("EQ"), services._ref("MCHS"), secrets.token_urlsafe(16), t0))
    db.ex("UPDATE trips SET band_id='0043' WHERE route_id='kolsai3'")


@asynccontextmanager
async def lifespan(app: FastAPI):
    db.conn()
    seed()
    services.signing_key()
    tasks = [asyncio.create_task(watchdog())]
    if telegram.enabled():
        tasks.append(asyncio.create_task(telegram.poll_forever()))
    yield
    for t in tasks:
        t.cancel()


app = FastAPI(title="Jaqyn", lifespan=lifespan)
# Android-приложение открывает экраны локально (https://localhost) и ходит в API с другого адреса.
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("JAQYN_CORS", "*").split(","),
                   allow_methods=["*"], allow_headers=["*"])
app.mount("/static", StaticFiles(directory=STATIC), name="static")


# ================================================================ доступ
def host_by_code(code: str) -> dict:
    h = db.q1("SELECT * FROM hosts WHERE code=?", (code,))
    if not h:
        raise HTTPException(404, "гостевой дом не найден")
    return h


def host_auth(code: str, pin: Optional[str]) -> dict:
    h = host_by_code(code)
    if not pin or not secrets.compare_digest(pin, h["pin"]):
        raise HTTPException(401, "неверный PIN хозяина")
    return h


def rescue_auth(pin: Optional[str]):
    if not pin or not secrets.compare_digest(pin, RESCUE_PIN):
        raise HTTPException(401, "неверный PIN спасателей")


def guest_auth(t: dict, token: Optional[str]):
    if not token or not secrets.compare_digest(token, t["token"]):
        raise HTTPException(403, "нет доступа к этой поездке")


# ================================================================ модели запросов
class GuestIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    country: str = Field(default="", max_length=60)
    passport_no: str = Field(min_length=3, max_length=20)
    birth_date: str = Field(default="", max_length=10)
    sex: str = Field(default="", max_length=1)
    lang: str = Field(default="ru", max_length=5)
    phone: str = Field(default="", max_length=30)
    emergency_contact: str = Field(default="", max_length=80)
    medical: str = Field(default="", max_length=200)


class CheckinIn(BaseModel):
    guest: GuestIn
    route_id: str
    group_size: int = Field(default=1, ge=1, le=20)
    return_in_minutes: int = Field(ge=1, le=60 * 72)
    pay_method: str = Field(default="kaspi", pattern="^(kaspi|alipay|card)$")
    want_band: bool = False


class TokenIn(BaseModel):
    token: str


class SosIn(BaseModel):
    token: str
    lat: Optional[float] = None
    lon: Optional[float] = None


class BandIn(BaseModel):
    band_id: Optional[str] = None


class PacketIn(BaseModel):
    packet: str


# ================================================================ API: общее
@app.get("/api/routes")
def routes():
    return list(services.ROUTES.values())


@app.get("/api/config")
def config():
    return {"demo": DEMO, "alarm_grace": ALARM_GRACE, "band_price": BAND_PRICE,
            "telegram": telegram.enabled(), "pubkey": services.public_key_b64(), "apk_url": APK_URL}


@app.get("/api/ticket/pubkey")
def pubkey():
    return {"alg": "Ed25519", "key": services.public_key_b64()}


@app.post("/api/ticket/verify")
def ticket_verify(body: dict):
    data = services.verify_ticket(str(body.get("code", "")))
    if not data:
        raise HTTPException(400, "подпись билета не сходится")
    return {"ok": True, "ticket": data}


# ================================================================ API: гость
@app.get("/api/hosts/{code}")
def host_public(code: str):
    h = host_by_code(code)
    return {k: h[k] for k in ("code", "name", "village", "phone")}


@app.get("/api/download-qr.svg")
def download_qr(request: Request):
    url = str(request.base_url).rstrip("/") + "/download"
    buf = io.BytesIO()
    segno.make(url, error="m").save(buf, kind="svg", scale=8, border=2, dark="#0A1430", xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml")


@app.get("/api/hosts/{code}/qr.svg")
def host_qr(code: str, request: Request):
    host_by_code(code)
    url = str(request.base_url).rstrip("/") + f"/g/{code}"
    buf = io.BytesIO()
    segno.make(url, error="m").save(buf, kind="svg", scale=8, border=2, dark="#0A1430", xmldecl=False)
    return Response(buf.getvalue(), media_type="image/svg+xml")


@app.post("/api/hosts/{code}/checkin")
async def checkin(code: str, body: CheckinIn):
    h = host_by_code(code)
    route = services.ROUTES.get(body.route_id)
    if not route:
        raise HTTPException(400, "неизвестный маршрут")
    g = body.guest
    t0 = now()
    gid = db.ex("""INSERT INTO guests(full_name,country,passport_no,birth_date,sex,lang,phone,emergency_contact,medical,created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?)""",
                (g.full_name.strip(), g.country.strip(), g.passport_no.strip().upper(), g.birth_date, g.sex, g.lang,
                 g.phone, g.emergency_contact, g.medical, t0))
    amount = route["fee"] * body.group_size + (BAND_PRICE if body.want_band else 0)
    token = secrets.token_urlsafe(16)
    tid = db.ex("""INSERT INTO trips(host_id,guest_id,route_id,group_size,status,start_at,expected_return,paid,pay_method,
                   amount,token,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                (h["id"], gid, route["id"], body.group_size, "active", t0, t0 + body.return_in_minutes * 60, 1,
                 body.pay_method, amount, token, t0))
    trip = get_trip(tid)
    guest = db.q1("SELECT * FROM guests WHERE id=?", (gid,))
    eq = services.eqonaq_register(guest, h)
    mchs = services.mchs_route_notice(guest, trip, route)
    db.ex("UPDATE trips SET eqonaq_ref=?, mchs_ref=? WHERE id=?", (eq, mchs, tid))
    add_event(tid, h["id"], "checkin", f"Новый гость: {g.full_name} ({g.country or '—'}), {route['name']}")
    broker.publish("trip", h["id"], {"trip_id": tid, "status": "active"})
    await telegram.notify_host(h["id"], f"🧭 Новый гость: {g.full_name}, {route['name']}, вернётся через {body.return_in_minutes // 60} ч {body.return_in_minutes % 60} мин."
                               + (" Просит SOS-часы." if body.want_band else ""))
    trip = get_trip(tid)
    ticket = services.make_ticket(trip, guest, route)
    ticket_svg = segno.make(ticket, error="l").svg_inline(scale=4, border=2, dark="#0A1430")
    return {"trip": trip_view(trip), "token": token, "ticket": ticket, "ticket_svg": ticket_svg}


@app.get("/api/trips/{trip_id}")
def trip_get(trip_id: int, token: str = Query(...)):
    t = get_trip(trip_id)
    guest_auth(t, token)
    return trip_view(t)


@app.post("/api/trips/{trip_id}/return")
async def trip_return(trip_id: int, body: Optional[TokenIn] = None, x_pin: Optional[str] = Header(None)):
    t = get_trip(trip_id)
    if x_pin:
        h = db.q1("SELECT * FROM hosts WHERE id=?", (t["host_id"],))
        host_auth(h["code"], x_pin)
    else:
        guest_auth(t, body.token if body else None)
    if t["status"] == "returned":
        return trip_view(t)
    set_status(t, "returned", f"Вернулся: {who(t)}", returned_at=now())
    await telegram.notify_host(t["host_id"], f"✅ Вернулся: {who(t)}")
    if t["status"] in ("alarm", "sos"):
        await telegram.notify_rescue(f"✅ Отбой тревоги: {who(t)} вернулся.")
    return trip_view(get_trip(trip_id))


@app.post("/api/trips/{trip_id}/sos")
async def trip_sos(trip_id: int, body: SosIn):
    t = get_trip(trip_id)
    guest_auth(t, body.token)
    await raise_sos(t, body.lat, body.lon, "телефон гостя")
    return trip_view(get_trip(trip_id))


async def raise_sos(t: dict, lat, lon, source: str):
    extra = {"last_seen": now()}
    if lat is not None and lon is not None:
        extra.update(last_lat=lat, last_lon=lon)
    point = f" Точка {lat:.4f}, {lon:.4f}." if lat is not None and lon is not None else ""
    set_status(t, "sos", f"SOS ({source}): {who(t)}.{point}", kind="sos", rescue_ack=0, **extra)
    text = f"🆘 SOS ({source}): {who(t)}.{point}"
    await telegram.notify_host(t["host_id"], text)
    await telegram.notify_rescue(text)


# ================================================================ API: хозяин
@app.get("/api/host/{code}/board")
def host_board(code: str, x_pin: Optional[str] = Header(None)):
    h = host_auth(code, x_pin)
    trips = db.q("SELECT * FROM trips WHERE host_id=? AND (status IN ('active','late','alarm','sos') OR returned_at > ?) ORDER BY "
                 "CASE status WHEN 'sos' THEN 0 WHEN 'alarm' THEN 1 WHEN 'late' THEN 2 WHEN 'active' THEN 3 ELSE 4 END, expected_return",
                 (h["id"], now() - 24 * 3600))
    bands = db.q("SELECT b.*, (SELECT id FROM trips t WHERE t.band_id=b.id AND t.status IN ('active','late','alarm','sos')) AS trip_id "
                 "FROM bands b WHERE host_id=? ORDER BY id", (h["id"],))
    events = db.q("SELECT * FROM events WHERE host_id=? ORDER BY id DESC LIMIT 20", (h["id"],))
    return {"host": {k: h[k] for k in ("code", "name", "village", "phone")}, "telegram_linked": bool(h["tg_chat_id"]),
            "trips": [trip_view(t) for t in trips], "bands": bands, "events": events, "now": now()}


@app.post("/api/host/{code}/trips/{trip_id}/band")
def host_band(code: str, trip_id: int, body: BandIn, x_pin: Optional[str] = Header(None)):
    h = host_auth(code, x_pin)
    t = get_trip(trip_id)
    if t["host_id"] != h["id"]:
        raise HTTPException(403, "чужая поездка")
    if body.band_id:
        b = db.q1("SELECT * FROM bands WHERE id=? AND host_id=?", (body.band_id, h["id"]))
        if not b:
            raise HTTPException(404, "нет таких часов")
        busy = db.q1("SELECT id FROM trips WHERE band_id=? AND status IN ('active','late','alarm','sos') AND id<>?", (b["id"], trip_id))
        if busy:
            raise HTTPException(409, "эти часы уже выданы")
    db.ex("UPDATE trips SET band_id=? WHERE id=?", (body.band_id, trip_id))
    add_event(trip_id, h["id"], "band", f"Часы {body.band_id} выданы: {who(t)}" if body.band_id else f"Часы сданы: {who(t)}")
    broker.publish("trip", h["id"], {"trip_id": trip_id})
    return trip_view(get_trip(trip_id))


@app.post("/api/host/{code}/trips/{trip_id}/demo-late")
def host_demo_late(code: str, trip_id: int, x_pin: Optional[str] = Header(None)):
    """Только для демо: переводит срок возврата в прошлое, чтобы показать опоздание и тревогу."""
    if not DEMO:
        raise HTTPException(403, "демо-режим выключен")
    h = host_auth(code, x_pin)
    t = get_trip(trip_id)
    if t["host_id"] != h["id"] or t["status"] not in ("active",):
        raise HTTPException(400, "можно только для гостя «в пути»")
    db.ex("UPDATE trips SET expected_return=? WHERE id=?", (now() - 1, trip_id))
    return {"ok": True}


# ================================================================ API: спасатели
@app.get("/api/rescue/overview")
def rescue_overview(x_pin: Optional[str] = Header(None)):
    rescue_auth(x_pin)
    trips = db.q("SELECT * FROM trips WHERE status IN ('active','late','alarm','sos') ORDER BY "
                 "CASE status WHEN 'sos' THEN 0 WHEN 'alarm' THEN 1 WHEN 'late' THEN 2 ELSE 3 END, expected_return")
    events = db.q("SELECT * FROM events ORDER BY id DESC LIMIT 40")
    counts = {s: 0 for s in ACTIVE}
    for t in trips:
        counts[t["status"]] += 1
    return {"trips": [trip_view(t) for t in trips], "events": events, "counts": counts,
            "routes": list(services.ROUTES.values()), "now": now()}


@app.post("/api/rescue/trips/{trip_id}/ack")
async def rescue_ack(trip_id: int, x_pin: Optional[str] = Header(None)):
    rescue_auth(x_pin)
    t = get_trip(trip_id)
    db.ex("UPDATE trips SET rescue_ack=1 WHERE id=?", (trip_id,))
    add_event(trip_id, t["host_id"], "ack", f"Спасатели выслали группу: {who(t)}")
    broker.publish("trip", t["host_id"], {"trip_id": trip_id})
    await telegram.notify_host(t["host_id"], f"🚑 Спасатели выслали группу: {who(t)}")
    return trip_view(get_trip(trip_id))


# ================================================================ API: шлюз LoRa
def gateway_auth(key: Optional[str]):
    if not key or not secrets.compare_digest(key, GATEWAY_KEY):
        raise HTTPException(401, "неверный ключ шлюза")


def parse_or_400(raw: str) -> dict:
    try:
        return services.parse_packet(raw)
    except ValueError as e:
        raise HTTPException(400, f"плохой пакет: {e}")


@app.post("/api/gateway/packet")
async def gateway_packet(request: Request, x_gateway_key: Optional[str] = Header(None)):
    gateway_auth(x_gateway_key)
    raw = (await request.body()).decode("utf-8", "replace").strip()
    if raw.startswith("{"):
        raw = PacketIn.model_validate_json(raw).packet
    return await handle_packet(parse_or_400(raw))


@app.post("/alerts")
async def gateway_alerts(request: Request, x_api_key: Optional[str] = Header(None), x_gateway_key: Optional[str] = Header(None)):
    """Формат прошивки шлюза Jaqyn Band rev A (firmware/jaqyn_gateway):
    {"device_id":"0042","type":"SOS","lat":..,"lon":..,"bat":3.87,"rssi":..,"snr":..,"gateway":"GW-01","raw":"JQ|..."}
    Ключ — заголовок X-Api-Key (API_KEY в прошивке) = JAQYN_GATEWAY_KEY."""
    gateway_auth(x_api_key or x_gateway_key)
    try:
        d = json.loads(await request.body())
    except ValueError:
        raise HTTPException(400, "ожидается JSON")
    raw = str(d.get("raw") or "")
    if not raw.startswith("JQ|"):
        parts = [f"ID={d.get('device_id', '')}"]
        if d.get("fix", True) and d.get("lat") is not None and d.get("lon") is not None:
            parts += [f"LAT={d['lat']}", f"LON={d['lon']}"]
        if d.get("bat") is not None:
            parts.append(f"BAT={d['bat']}")
        raw = "JQ|" + "|".join(parts) + "|" + str(d.get("type") or "PING")
    p = parse_or_400(raw)
    if d.get("gateway"):
        p["GW"] = str(d["gateway"])[:20]
    return await handle_packet(p)


async def handle_packet(p: dict) -> dict:
    band = db.q1("SELECT * FROM bands WHERE id=?", (p["ID"],))
    if not band:
        raise HTTPException(404, "неизвестные часы")
    db.ex("UPDATE bands SET last_seen=?, battery=COALESCE(?, battery) WHERE id=?", (now(), p.get("BAT"), band["id"]))
    t = db.q1("SELECT * FROM trips WHERE band_id=? AND status IN ('active','late','alarm','sos')", (band["id"],))
    lat, lon = p.get("LAT"), p.get("LON")
    if not t:
        add_event(None, band["host_id"], "band", f"Пакет {p['kind']} от часов {band['id']} без активной поездки", lat, lon)
        return {"ok": True, "trip": None}
    if p["kind"] == "SOS":
        await raise_sos(t, lat, lon, f"часы {band['id']}, LoRa" + (f" через {p['GW']}" if p.get("GW") else ""))
    elif p["kind"] == "CANCEL" and t["status"] == "sos":
        set_status(t, "active", f"SOS отменён с часов {band['id']}: {who(t)}", kind="cancel")
        await telegram.notify_rescue(f"Отмена SOS с часов {band['id']}: {who(t)}")
    else:
        if lat is not None and lon is not None:
            db.ex("UPDATE trips SET last_lat=?, last_lon=?, last_seen=? WHERE id=?", (lat, lon, now(), t["id"]))
        broker.publish("trip", t["host_id"], {"trip_id": t["id"]})
    return {"ok": True, "trip": t["id"], "kind": p["kind"]}


# ================================================================ живой поток
@app.get("/api/stream")
async def stream(request: Request, scope: str, pin: str):
    if scope == "rescue":
        rescue_auth(pin)
        sc = "rescue"
    elif scope.startswith("host:"):
        h = host_auth(scope[5:], pin)
        sc = f"host:{h['id']}"
    else:
        raise HTTPException(400, "scope")
    q = broker.subscribe(sc)

    async def gen():
        try:
            yield "retry: 3000\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15)
                    yield f"data: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            broker.unsubscribe(q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# ================================================================ экраны
@app.get("/sw.js")
def sw():
    return FileResponse(STATIC / "sw.js", media_type="application/javascript")


@app.get("/manifest.webmanifest")
def manifest():
    return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json")


@app.get("/healthz", response_class=PlainTextResponse)
def health():
    return "ok"


@app.get("/")
@app.get("/g/{code}")
@app.get("/host/{code}")
@app.get("/rescue")
@app.get("/ranger")
@app.get("/download")
def spa(code: Optional[str] = None):
    return FileResponse(STATIC / "index.html")
