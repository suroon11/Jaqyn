import asyncio
import os
import tempfile

import pytest

os.environ["JAQYN_DEMO"] = "1"
os.environ["JAQYN_ALARM_GRACE"] = "60"
os.environ["JAQYN_KEY"] = os.path.join(tempfile.mkdtemp(), "k.key")

from fastapi.testclient import TestClient  # noqa: E402

from app import db, main, services  # noqa: E402

PIN = {"X-Pin": "1234"}
RPIN = {"X-Pin": "112"}
GW = {"X-Gateway-Key": "demo-gateway-key"}


@pytest.fixture()
def client():
    db.reset(os.path.join(tempfile.mkdtemp(), "t.db"))
    with TestClient(main.app) as c:
        yield c


def checkin(c, **kw):
    body = {"guest": {"full_name": "Li Wei", "country": "Китай", "passport_no": "E12345678", "lang": "zh"},
            "route_id": "kaindy", "group_size": 2, "return_in_minutes": 240, "pay_method": "alipay", "want_band": True}
    body.update(kw)
    r = c.post("/api/hosts/saty1/checkin", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_checkin_registers_and_signs_ticket(client):
    d = checkin(client)
    t = d["trip"]
    assert t["status"] == "active" and t["eqonaq_ref"].startswith("EQ-") and t["mchs_ref"].startswith("MCHS-")
    assert t["amount"] == 865 * 2 + 2000
    data = services.verify_ticket(d["ticket"])
    assert data and data["n"] == "Li Wei" and data["g"] == 2
    bad = d["ticket"][:-3] + ("AAA" if not d["ticket"].endswith("AAA") else "BBB")
    assert services.verify_ticket(bad) is None


def test_host_board_requires_pin(client):
    assert client.get("/api/host/saty1/board").status_code == 401
    assert client.get("/api/host/saty1/board", headers={"X-Pin": "0000"}).status_code == 401
    r = client.get("/api/host/saty1/board", headers=PIN)
    assert r.status_code == 200 and len(r.json()["trips"]) >= 3


def test_late_then_alarm(client):
    d = checkin(client)
    tid = d["trip"]["id"]
    assert client.post(f"/api/host/saty1/trips/{tid}/demo-late", headers=PIN).status_code == 200
    asyncio.run(main.check_overdue())
    assert db.q1("SELECT status FROM trips WHERE id=?", (tid,))["status"] == "late"
    asyncio.run(main.check_overdue(db.now() + 61))
    assert db.q1("SELECT status FROM trips WHERE id=?", (tid,))["status"] == "alarm"
    r = client.post(f"/api/trips/{tid}/return", json={"token": d["token"]})
    assert r.json()["status"] == "returned"


def test_gateway_sos_from_band(client):
    d = checkin(client)
    tid = d["trip"]["id"]
    r = client.post(f"/api/host/saty1/trips/{tid}/band", json={"band_id": "0042"}, headers=PIN)
    assert r.status_code == 200
    # те же часы нельзя выдать второй раз
    d2 = checkin(client)
    assert client.post(f"/api/host/saty1/trips/{d2['trip']['id']}/band", json={"band_id": "0042"}, headers=PIN).status_code == 409
    assert client.post("/api/gateway/packet", content="JQ|ID=0042|SOS").status_code == 401
    r = client.post("/api/gateway/packet", content="JQ|ID=0042|LAT=42.9846|LON=78.4650|BAT=77|SOS", headers=GW)
    assert r.status_code == 200 and r.json()["kind"] == "SOS"
    ov = client.get("/api/rescue/overview", headers=RPIN).json()
    sos = [t for t in ov["trips"] if t["id"] == tid][0]
    assert sos["status"] == "sos" and abs(sos["last_lat"] - 42.9846) < 1e-6
    assert client.post(f"/api/rescue/trips/{tid}/ack", headers=RPIN).json()["rescue_ack"] is True


def test_guest_actions_need_token(client):
    d = checkin(client)
    tid = d["trip"]["id"]
    assert client.post(f"/api/trips/{tid}/sos", json={"token": "nope"}).status_code == 403
    assert client.get(f"/api/trips/{tid}", params={"token": "nope"}).status_code == 403
    assert client.post(f"/api/trips/{tid}/sos", json={"token": d["token"], "lat": 42.98, "lon": 78.46}).json()["status"] == "sos"


def test_parse_packet():
    p = services.parse_packet("JQ|ID=0042|LAT=42.98|LON=78.46|BAT=78|SOS")
    assert p == {"kind": "SOS", "ID": "0042", "LAT": 42.98, "LON": 78.46, "BAT": 78}
    assert services.parse_packet("JQ|ID=7")["kind"] == "PING"
    v = services.parse_packet("JQ|ID=0042|LAT=0.000000|LON=0.000000|BAT=3.87|SOS")
    assert v["BAT"] == 63 and "LAT" not in v
    assert services.parse_packet("JQ|ID=1|TEST")["kind"] == "PING"
    for bad in ("XX|ID=1", "JQ|LAT=1", "JQ|ID=1|BOOM"):
        with pytest.raises(ValueError):
            services.parse_packet(bad)


def test_bad_input_rejected(client):
    r = client.post("/api/hosts/saty1/checkin", json={"guest": {"full_name": "A", "passport_no": "1"},
                                                     "route_id": "kaindy", "return_in_minutes": 60})
    assert r.status_code == 422
    assert client.post("/api/hosts/nope/checkin", json={}).status_code in (404, 422)


def test_firmware_gateway_alerts(client):
    """Шлюз из firmware/jaqyn_gateway шлёт JSON на /alerts с X-Api-Key."""
    d = checkin(client)
    tid = d["trip"]["id"]
    client.post(f"/api/host/saty1/trips/{tid}/band", json={"band_id": "0042"}, headers=PIN)
    body = {"device_id": "0042", "type": "SOS", "lat": 42.9846, "lon": 78.465, "bat": 3.87, "rssi": -112.0,
            "snr": -7.5, "gateway": "GW-01", "raw": "JQ|ID=0042|LAT=42.984600|LON=78.465000|BAT=3.87|SOS", "fix": True}
    assert client.post("/alerts", json=body).status_code == 401
    r = client.post("/alerts", json=body, headers={"X-Api-Key": "demo-gateway-key"})
    assert r.status_code == 200 and r.json()["kind"] == "SOS"
    t = client.get(f"/api/trips/{tid}", params={"token": d["token"]}).json()
    assert t["status"] == "sos" and t["band"]["battery"] == 63
    body2 = dict(body, type="CANCEL", raw="")
    assert client.post("/alerts", json=body2, headers={"X-Api-Key": "demo-gateway-key"}).json()["kind"] == "CANCEL"
