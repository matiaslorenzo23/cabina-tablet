"""Inversiones: el resumen de tu portafolio, desde la fuente que configures. Cada 5 minutos.

Dos formas de conectarlo en config.json (ver README):

1) Tenencias a mano, con precios de CoinGecko (sin clave):
   "investments": {"holdings": [
       {"coingecko": "bitcoin", "symbol": "BTC", "qty": 0.05, "invested": 2500},
       {"coingecko": "ethereum", "symbol": "ETH", "qty": 1.2, "invested": 3000}]}

2) Tu propio programa (tu app, una planilla, un exchange): un comando que imprime una línea JSON
   con el formato de abajo. Opcional: "refresh_command", que corre el botón Actualizar antes de leer.
   "investments": {"command": "python mi_portafolio.py", "cwd": "C:/ruta", "refresh_command": "..."}

   {"total": 4000, "invested": 5000,
    "assets": [{"symbol": "BTC", "qty": 0.03, "value": 1580, "price": 52700, "ch24": -1.2,
                "pnlPct": -20, "pnl": -400, "alloc": 39.5,
                "invested": 1980, "breakEven": 66000, "ch7": -3.1, "ch30": 8.4}],  (estos 4, opcionales: detalle del activo)
    "history": [["2026-08-01", 3500, 4200, 60000, 2500, -1.2], ...],
               (opcional: fecha, valor, invertido; y para la pestaña Rendimiento, precio de BTC, de ETH y
                el % del día sin contar aportes. Mandá toda la historia: los rangos 1S…Todo se cortan acá)
    "fx": {"currency": "ARS", "rate": 1750},                   (opcional: muestra el total en esa moneda)
    "dca": {"signal": "x1", "invested": 1500, "value": 1400, "activations": 15, "weeks": 15, "diffPct": 1.5, "diffUSD": 20,
            "btcOnly": 1380, "avgWeekly": 50, "lastDate": "2026-12-03T15:00:00Z",       (opcionales: detalle del DCA)
            "history": [["2026-08-01", 1400, 1500, 60000, null, -0.8], ...],  (opcional: gráfico del DCA, mismo formato que history)
            "plan": {"amount": 50, "next": "2026-12-10T15:00:00Z", "allocations": [{"symbol": "BTC", "pct": 60}]}}}
                                                               (opcional: compras periódicas)
"""
import asyncio
import json
import time

import aiohttp

NO_WINDOW = 0x08000000
hub = cfg = None
_lock = asyncio.Lock()


async def _shell(command, cwd, timeout):
    p = await asyncio.create_subprocess_shell(
        command, cwd=cwd or None, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, creationflags=NO_WINDOW)
    try:
        out, err = await asyncio.wait_for(p.communicate(), timeout)
    except asyncio.TimeoutError:
        p.kill()
        raise RuntimeError("tardó demasiado")
    if p.returncode:
        raise RuntimeError(err.decode(errors="replace").strip()[-160:] or f"salió con código {p.returncode}")
    return out.decode(errors="replace")


async def from_command(src):
    return json.loads((await _shell(src["command"], src.get("cwd"), 120)).strip().splitlines()[-1])


async def from_holdings(src):
    """Precios en vivo de CoinGecko para una lista de tenencias cargada a mano."""
    hs = src["holdings"]
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as http:
        async with http.get("https://api.coingecko.com/api/v3/simple/price", params={
                "ids": ",".join(h["coingecko"] for h in hs), "vs_currencies": "usd", "include_24hr_change": "true"}) as r:
            prices = await r.json()
    assets = []
    for h in hs:
        p = prices.get(h["coingecko"], {})
        price = p.get("usd")
        value = (price or 0) * h["qty"]
        inv = h.get("invested")
        assets.append({"symbol": h.get("symbol", h["coingecko"]).upper(), "qty": h["qty"], "value": value, "price": price,
                       "ch24": p.get("usd_24h_change"), "pnl": value - inv if inv else None,
                       "pnlPct": (value - inv) / inv * 100 if inv else None})
    total = sum(a["value"] for a in assets)
    for a in assets:
        a["alloc"] = a["value"] / total * 100 if total else 0
    invested = sum(h.get("invested") or 0 for h in hs)
    return {"total": total, "invested": invested or None, "assets": assets}


async def snapshot():
    src = cfg.get("investments") or {}
    if src.get("command"):
        d = await from_command(src)
    elif src.get("holdings"):
        d = await from_holdings(src)
    else:
        return {"configured": False}
    d["assets"] = sorted((a for a in d.get("assets", []) if a.get("value", 0) > 0.5), key=lambda a: -a["value"])
    listed = sum(a["value"] for a in d["assets"])
    prev = sum(a["value"] / (1 + a["ch24"] / 100) if a.get("ch24") is not None and a["ch24"] > -100 else a["value"]
               for a in d["assets"])
    d.update(configured=True, ch24=round(listed - prev, 2), ch24Pct=round((listed - prev) / prev * 100, 2) if prev else None,
             assets=d["assets"][:8], ts=round(time.time()), refreshable=bool(src.get("refresh_command") or src.get("holdings")))
    return d


async def _publish():
    try:
        hub.publish("investments", await snapshot())
    except Exception as e:  # sin red o la fuente falló: queda el último dato, con el error
        hub.publish("investments", dict(hub.state.get("investments") or {}, error=str(e)[:160], refreshing=False))


async def run(h, c):
    global hub, cfg
    hub, cfg = h, c
    while True:
        if not _lock.locked():
            async with _lock:
                await _publish()
        await asyncio.sleep(300)


async def command(action, args):
    """Botón Actualizar: corre "refresh_command" (si hay) y vuelve a leer."""
    if action != "refresh" or _lock.locked():
        return
    import mod_claude
    src = cfg.get("investments") or {}
    async with _lock:
        hub.publish("investments", dict(hub.state.get("investments") or {}, refreshing=True))
        ok = True
        if src.get("refresh_command"):
            try:
                await _shell(src["refresh_command"], src.get("cwd"), 180)
            except RuntimeError:
                ok = False
        await _publish()
        mod_claude.toast("Precios actualizados" if ok else "No se pudieron actualizar los precios", sound=False)
