"""Finanzas: estado de resultados por proyecto y flujo de fondos, desde la fuente que configures. Cada 10 minutos.

En config.json, un comando (tu app, tu planilla exportada, tu sistema contable) que imprima una línea JSON:
  "finance": {"command": "python C:/ruta/mis_finanzas.py", "cwd": "C:/ruta"}

  {"currency": "ARS", "period": "2026-12",
   "projects": [{"name": "Mi proyecto",
                 "month": {"income": 150000, "fixed": 30000, "variable": 10000,      (o null si no tuvo movimientos)
                           "lines": [{"type": "fixed", "name": "Hosting", "amount": 30000}, ...]},  (opcional: conceptos)
                 "year":  {"income": 900000, "fixed": 200000, "variable": 60000},
                 "years": {"2025": {...como "year"...}, "2026": ...},                (opcional: para pasar de año con ‹ ›; el actual, hasta hoy)
                 "months": [{"month": "2026-07", "income": 50000, "expenses": 20000,   (opcional: su flujo, para el detalle y para pasar de mes con ‹ ›)
                             "fixed": 15000, "variable": 5000, "lines": [...]}, ...]}],  (fixed, variable y lines, opcionales: el detalle de cada mes)
   "months": [{"month": "2026-07", "income": 120000, "expenses": 80000}, ...],      (flujo de fondos, de más viejo a más nuevo; con "years", toda la historia)
   "opening": 0}                                                                    (saldo antes del primer mes)
"""
import asyncio
import json
import time

from mod_investments import _shell

hub = cfg = None
_lock = asyncio.Lock()


async def snapshot():
    src = cfg.get("finance") or {}
    if not src.get("command"):
        return {"configured": False}
    d = json.loads((await _shell(src["command"], src.get("cwd"), 120)).strip().splitlines()[-1])
    d.update(configured=True, ts=round(time.time()))
    return d


async def _publish():
    try:
        hub.publish("finance", await snapshot())
    except Exception as e:  # la fuente falló: queda el último dato, con el error
        hub.publish("finance", dict(hub.state.get("finance") or {}, error=str(e)[:160], refreshing=False))


async def run(h, c):
    global hub, cfg
    hub, cfg = h, c
    while True:
        if not _lock.locked():
            async with _lock:
                await _publish()
        await asyncio.sleep(600)


async def command(action, args):
    if action != "refresh" or _lock.locked():
        return
    async with _lock:
        hub.publish("finance", dict(hub.state.get("finance") or {}, refreshing=True))
        await _publish()
