"""Маршруты, заглушки госсистем, подпись билетов и разбор LoRa-пакетов."""
from typing import Optional
import base64
import json
import os
import random
import string

from nacl.signing import SigningKey, VerifyKey
from nacl.exceptions import BadSignatureError

# ---------------------------------------------------------------- маршруты
# Координаты приблизительные, для демо-карты. Перед пилотом заменить треками GPX.
ROUTES = {
    "kolsai1": {
        "id": "kolsai1", "name": "Нижний Кольсай", "name_en": "Lower Kolsai Lake",
        "name_zh": "下科尔赛湖", "name_hi": "निचली कोलसाई झील",
        "park": "ГНПП «Кольсай колдери»", "hours": 3, "risk": "низкий", "fee": 865,
        "signal": "есть 4G у озера",
        "path": [[43.0410, 78.4090], [43.0150, 78.3600], [42.9980, 78.3260]],
    },
    "kolsai2": {
        "id": "kolsai2", "name": "Кольсай 1 → 2", "name_en": "Kolsai Lakes 1 → 2",
        "name_zh": "科尔赛湖 1 → 2", "name_hi": "कोलसाई झील 1 → 2",
        "park": "ГНПП «Кольсай колдери»", "hours": 7, "risk": "средний", "fee": 865,
        "signal": "связь пропадает на тропе",
        "path": [[42.9980, 78.3260], [42.9850, 78.3290], [42.9700, 78.3280], [42.9580, 78.3240]],
    },
    "kolsai3": {
        "id": "kolsai3", "name": "Кольсай 2 → 3", "name_en": "Kolsai Lakes 2 → 3",
        "name_zh": "科尔赛湖 2 → 3", "name_hi": "कोलसाई झील 2 → 3",
        "park": "ГНПП «Кольсай колдери»", "hours": 11, "risk": "высокий", "fee": 865,
        "signal": "связи нет, нужен Jaqyn Band",
        "path": [[42.9580, 78.3240], [42.9480, 78.3200], [42.9390, 78.3170]],
    },
    "kaindy": {
        "id": "kaindy", "name": "Озеро Кайынды", "name_en": "Kaindy Lake",
        "name_zh": "凯因迪湖", "name_hi": "काइंडी झील",
        "park": "ГНПП «Кольсай колдери»", "hours": 4, "risk": "средний", "fee": 865,
        "signal": "связи нет, нужен Jaqyn Band",
        "path": [[43.0410, 78.4090], [43.0150, 78.4500], [42.9980, 78.4640], [42.9846, 78.4650]],
    },
}

# ---------------------------------------------------------------- заглушки госсистем
# У eQonaq и МЧС нет публичного API для партнёров (на момент хакатона не найдено).
# Эти функции имитируют ответ «принято» с номером, чтобы показать полный путь.

def _ref(prefix: str) -> str:
    return prefix + "-" + "".join(random.choices(string.digits, k=8))


def eqonaq_register(guest: dict, host: dict) -> str:
    """Уведомление о прибытии иностранца (заглушка eQonaq)."""
    return _ref("EQ")


def mchs_route_notice(guest: dict, trip: dict, route: dict) -> str:
    """Уведомление МЧС о выходе на маршрут (заглушка)."""
    return _ref("MCHS")


# ---------------------------------------------------------------- билеты
_KEY_PATH = os.environ.get("JAQYN_KEY", os.path.join(os.path.dirname(__file__), "..", "signing.key"))
_sk: Optional[SigningKey] = None


def signing_key() -> SigningKey:
    global _sk
    if _sk is None:
        seed_hex = os.environ.get("JAQYN_SIGNING_SEED")
        if seed_hex:
            _sk = SigningKey(bytes.fromhex(seed_hex))
        elif os.path.exists(_KEY_PATH):
            _sk = SigningKey(open(_KEY_PATH, "rb").read())
        else:
            _sk = SigningKey.generate()
            with open(_KEY_PATH, "wb") as f:
                f.write(bytes(_sk))
    return _sk


def b64u(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def b64u_dec(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def public_key_b64() -> str:
    return b64u(bytes(signing_key().verify_key))


def make_ticket(trip: dict, guest: dict, route: dict) -> str:
    """Билет = base64url(JSON) + '.' + base64url(подпись Ed25519). Проверяется офлайн."""
    payload = {
        "v": 1, "t": trip["id"], "n": guest["full_name"], "c": guest.get("country") or "",
        "r": route["name"], "p": route["park"], "g": trip["group_size"],
        "from": trip["start_at"], "to": trip["expected_return"] + 6 * 3600,
    }
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    sig = signing_key().sign(body).signature
    return "JQT1." + b64u(body) + "." + b64u(sig)


def verify_ticket(code: str) -> Optional[dict]:
    try:
        prefix, body, sig = code.strip().split(".")
        if prefix != "JQT1":
            return None
        VerifyKey(bytes(signing_key().verify_key)).verify(b64u_dec(body), b64u_dec(sig))
        return json.loads(b64u_dec(body))
    except (ValueError, BadSignatureError):
        return None


# ---------------------------------------------------------------- LoRa-пакеты
def parse_packet(raw: str) -> dict:
    """Разбор пакета часов: 'JQ|ID=0042|LAT=42.98|LON=78.46|BAT=78|SOS'.

    Последнее поле без '=' — тип: SOS, PING или CANCEL. Без него считаем PING.
    """
    parts = [p.strip() for p in raw.strip().split("|") if p.strip()]
    if not parts or parts[0] != "JQ":
        raise ValueError("пакет должен начинаться с JQ")
    out = {"kind": "PING"}
    for p in parts[1:]:
        if "=" in p:
            k, v = p.split("=", 1)
            out[k.strip().upper()] = v.strip()
        else:
            out["kind"] = p.upper()
    if "ID" not in out:
        raise ValueError("нет ID устройства")
    if out["kind"] == "TEST":
        out["kind"] = "PING"
    if out["kind"] not in ("SOS", "PING", "CANCEL"):
        raise ValueError("неизвестный тип пакета")
    for k in ("LAT", "LON"):
        if k in out:
            out[k] = float(out[k])
    if "LAT" in out and "LON" in out and out["LAT"] == 0 and out["LON"] == 0:
        del out["LAT"], out["LON"]  # у часов ещё нет GPS-фикса
    if "BAT" in out:
        out["BAT"] = battery_percent(float(out["BAT"]))
    return out


def battery_percent(v: float) -> int:
    """Часы rev A шлют напряжение LiPo (3.87), старый формат — проценты (78)."""
    if v <= 5:
        v = (v - 3.3) / (4.2 - 3.3) * 100
    return max(0, min(100, round(v)))
