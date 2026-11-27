"""Уведомления в Telegram. Работают, только если задан TELEGRAM_BOT_TOKEN.

Хозяин привязывает чат так: открывает бота по ссылке t.me/<бот>?start=<код>-<PIN>
(ссылка показана на табло). Спасатели получают тревоги в чат TELEGRAM_RESCUE_CHAT_ID.
"""
from typing import Optional
import asyncio
import logging
import os

import httpx

from . import db

log = logging.getLogger("jaqyn.tg")
TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "").strip()
RESCUE_CHAT = os.environ.get("TELEGRAM_RESCUE_CHAT_ID", "").strip()
API = f"https://api.telegram.org/bot{TOKEN}"


def enabled() -> bool:
    return bool(TOKEN)


async def send(chat_id: Optional[str], text: str):
    if not (enabled() and chat_id):
        return
    try:
        async with httpx.AsyncClient(timeout=10) as c:
            await c.post(f"{API}/sendMessage", json={"chat_id": chat_id, "text": text})
    except Exception as e:  # сеть не должна ронять сервер
        log.warning("telegram send failed: %s", e)


async def notify_host(host_id: int, text: str):
    h = db.q1("SELECT tg_chat_id FROM hosts WHERE id=?", (host_id,))
    if h:
        await send(h["tg_chat_id"], text)


async def notify_rescue(text: str):
    await send(RESCUE_CHAT, text)


async def poll_forever():
    """Долгий опрос getUpdates: ловим /start <код>-<PIN> и запоминаем чат хозяина."""
    if not enabled():
        return
    offset = 0
    async with httpx.AsyncClient(timeout=40) as c:
        while True:
            try:
                r = await c.get(f"{API}/getUpdates", params={"timeout": 30, "offset": offset})
                for upd in r.json().get("result", []):
                    offset = upd["update_id"] + 1
                    msg = upd.get("message") or {}
                    text = (msg.get("text") or "").strip()
                    chat = str(msg.get("chat", {}).get("id", ""))
                    if text.startswith("/start"):
                        arg = text.split(maxsplit=1)[1] if " " in text else ""
                        code, _, pin = arg.partition("-")
                        h = db.q1("SELECT * FROM hosts WHERE code=? AND pin=?", (code, pin))
                        if h:
                            db.ex("UPDATE hosts SET tg_chat_id=? WHERE id=?", (chat, h["id"]))
                            await send(chat, f"Jaqyn: чат привязан к «{h['name']}». Сюда придут новые гости и тревоги.")
                        else:
                            await send(chat, "Jaqyn: откройте бота по ссылке с табло хозяина.")
            except Exception as e:
                log.warning("telegram poll failed: %s", e)
                await asyncio.sleep(5)
