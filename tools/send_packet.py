"""Имитация шлюза LoRa: отправляет пакет часов на сервер, пока железо не собрано.

Примеры:
  python tools/send_packet.py SOS            # SOS с часов 0042 у Кайынды
  python tools/send_packet.py PING --id 0043 --lat 42.95 --lon 78.32
  python tools/send_packet.py CANCEL
"""
import argparse
import os
import urllib.request

p = argparse.ArgumentParser()
p.add_argument("kind", choices=["SOS", "PING", "CANCEL"])
p.add_argument("--id", default="0042")
p.add_argument("--lat", type=float, default=42.9851)
p.add_argument("--lon", type=float, default=78.4632)
p.add_argument("--bat", type=int, default=74)
p.add_argument("--url", default=os.environ.get("JAQYN_URL", "http://localhost:8000"))
p.add_argument("--key", default=os.environ.get("JAQYN_GATEWAY_KEY", "demo-gateway-key"))
a = p.parse_args()

packet = f"JQ|ID={a.id}|LAT={a.lat}|LON={a.lon}|BAT={a.bat}|{a.kind}"
req = urllib.request.Request(a.url.rstrip("/") + "/api/gateway/packet", data=packet.encode(),
                             headers={"X-Gateway-Key": a.key}, method="POST")
print(packet)
print(urllib.request.urlopen(req).read().decode())
