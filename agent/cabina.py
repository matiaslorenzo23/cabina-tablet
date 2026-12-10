"""Cabina: agente de la PC. Junta datos y los empuja a la tablet por WebSocket.

Corre: %LOCALAPPDATA%\\cabina\\venv\\Scripts\\pythonw.exe agent\\cabina.py
"""
import asyncio
import json
import os
import secrets
import socket
import sys
import time
from pathlib import Path

from aiohttp import WSMsgType, web

import mod_analyst
import mod_claude
import mod_deploys
import mod_finance
import mod_investments
import mod_iracing
import mod_mixer
import mod_music
import mod_pc
import mod_spotify
import mod_teclas
import mod_weather

PORT = 47800          # HTTP + WebSocket
DISCOVERY_PORT = 47801  # UDP: la tablet pregunta "CABINA?" por broadcast
ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("LOCALAPPDATA", ".")) / "cabina"
CONFIG = DATA / "config.json"


def load_config():
    if CONFIG.exists():
        return json.loads(CONFIG.read_text("utf-8"))
    return {"tokens": {}}


def save_config(cfg):
    DATA.mkdir(parents=True, exist_ok=True)
    CONFIG.write_text(json.dumps(cfg, indent=2), "utf-8")


class Hub:
    """Guarda el último estado de cada tema y lo manda solo cuando cambia."""

    def __init__(self):
        self.state = {}
        self.clients = {}  # ws -> set de temas suscriptos
        self.remote = set()  # conexiones de tablets (no de esta PC)
        self.handlers = {}  # tema -> función async(action, args)

    def publish(self, topic, data):
        if self.state.get(topic) == data:
            return
        self.state[topic] = data
        msg = json.dumps({"topic": topic, "data": data})
        for ws, subs in list(self.clients.items()):
            if topic in subs and not ws.closed:
                asyncio.ensure_future(ws.send_str(msg))

    async def subscribe(self, ws, topics):
        self.clients[ws] = set(topics)
        # hora de la PC, para que la tablet corrija la diferencia con su reloj
        await ws.send_str(json.dumps({"topic": "_time", "data": time.time()}))
        for t in topics:
            if t in self.state:
                await ws.send_str(json.dumps({"topic": t, "data": self.state[t]}))


hub = Hub()
cfg = load_config()
pending = {}  # id -> {"name", "code", "token"}


def is_local(request):
    return request.remote in ("127.0.0.1", "::1")


def authorized(request):
    return is_local(request) or request.query.get("t") in cfg["tokens"]


async def ws_handler(request):
    if not authorized(request):
        raise web.HTTPUnauthorized()
    ws = web.WebSocketResponse(heartbeat=20)
    await ws.prepare(request)
    hub.clients[ws] = set()
    if not is_local(request):
        hub.remote.add(ws)
    try:
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                continue
            m = json.loads(msg.data)
            if "hello" in m:  # pantalla y navegador de la tablet, para ajustar el diseño
                (DATA / "pantalla.json").write_text(json.dumps(dict(m["hello"], ip=request.remote)), "utf-8")
            elif "sub" in m:
                await hub.subscribe(ws, m["sub"])
            elif "cmd" in m and m["cmd"] in hub.handlers:
                # en paralelo: una orden larga (actualizar precios, radio) no frena a las demás
                asyncio.ensure_future(hub.handlers[m["cmd"]](m.get("action"), m.get("args") or {}))
    finally:
        hub.clients.pop(ws, None)
        hub.remote.discard(ws)
    return ws


# --- Emparejamiento: la tablet pide, la PC (solo desde 127.0.0.1) aprueba ---
async def pair_request(request):
    body = await request.json()
    pid = secrets.token_hex(8)
    pending[pid] = {"name": str(body.get("name", "tablet"))[:40], "code": f"{secrets.randbelow(10000):04d}", "token": None}
    return web.json_response({"id": pid, "code": pending[pid]["code"]})


async def pair_status(request):
    p = pending.get(request.match_info["id"])
    if not p:
        raise web.HTTPNotFound()
    return web.json_response({"token": p["token"]})


async def admin_page(request):
    if not is_local(request):
        raise web.HTTPForbidden()
    rows = "".join(
        f'<li>{p["name"]} — código <b>{p["code"]}</b> '
        f'<form method="post" action="/admin/approve/{pid}" style="display:inline"><button>Aceptar</button></form></li>'
        for pid, p in pending.items() if not p["token"])
    devices = "".join(f"<li>{n}</li>" for n in cfg["tokens"].values())
    html = (f"<meta charset=utf-8><title>Cabina</title><body style='font:16px system-ui;background:#111;color:#eee;padding:24px'>"
            f"<h2>Cabina</h2><h3>Pedidos de emparejamiento</h3><ul>{rows or '<li>Ninguno</li>'}</ul>"
            f"<h3>Tablets emparejadas</h3><ul>{devices or '<li>Ninguna</li>'}</ul></body>")
    return web.Response(text=html, content_type="text/html")


async def admin_approve(request):
    if not is_local(request):
        raise web.HTTPForbidden()
    p = pending.get(request.match_info["id"])
    if p and not p["token"]:
        p["token"] = secrets.token_urlsafe(24)
        cfg["tokens"][p["token"]] = p["name"]
        save_config(cfg)
    raise web.HTTPFound("/admin")


async def no_cache(request, response):
    """Sin esto el WebView guarda app.js/app.css y al recargarse sigue con la versión vieja."""
    if request.path.startswith("/ui/"):
        response.headers["Cache-Control"] = "no-cache"


async def index(request):
    return web.FileResponse(ROOT / "ui" / "index.html", headers={"Cache-Control": "no-cache"})


async def ui_watch():
    """Cuando cambia algún archivo de ui/, la tablet se recarga sola."""
    while True:
        files = [p for p in (ROOT / "ui").iterdir() if p.is_file()]
        hub.publish("_ui", round(max((p.stat().st_mtime for p in files), default=0)))
        await asyncio.sleep(2)


class Discovery(asyncio.DatagramProtocol):
    def connection_made(self, transport):
        self.transport = transport

    def datagram_received(self, data, addr):
        if data.strip() == b"CABINA?":
            self.transport.sendto(f"CABINA {PORT}".encode(), addr)


async def main():
    app = web.Application()
    app.on_response_prepare.append(no_cache)
    app.add_routes([
        web.get("/", index),
        web.get("/ws", ws_handler),
        web.post("/api/pair", pair_request),
        web.get("/api/pair/{id}", pair_status),
        web.get("/admin", admin_page),
        web.post("/admin/approve/{id}", admin_approve),
        web.static("/ui", ROOT / "ui"),
        *mod_claude.ROUTES,
        *mod_spotify.ROUTES,
        *mod_music.ROUTES,
    ])
    mod_spotify.setup(cfg, save_config, hub)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "0.0.0.0", PORT).start()

    loop = asyncio.get_running_loop()
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.bind(("0.0.0.0", DISCOVERY_PORT))
    await loop.create_datagram_endpoint(Discovery, sock=sock)

    hub.handlers["music"] = mod_music.command
    hub.handlers["claude"] = mod_claude.command
    hub.handlers["mixer"] = mod_mixer.command
    hub.handlers["investments"] = mod_investments.command
    hub.handlers["finance"] = mod_finance.command
    hub.handlers["analyst"] = mod_analyst.command
    hub.handlers["spotify"] = mod_spotify.command
    hub.handlers["pc"] = mod_pc.command
    hub.handlers["teclas"] = mod_teclas.command
    print(f"Cabina escuchando en :{PORT}", flush=True)
    await asyncio.gather(mod_pc.run(hub), mod_music.run(hub), mod_claude.run(hub), ui_watch(),
                         mod_iracing.run(hub), mod_investments.run(hub, cfg), mod_deploys.run(hub, cfg),
                         mod_weather.run(hub, cfg), mod_mixer.run(hub), mod_finance.run(hub, cfg), mod_analyst.run(hub, cfg),
                         mod_teclas.run(hub, cfg))


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).parent))
    # corre sin ventana: todo lo que imprime va a %LOCALAPPDATA%\cabina\cabina.log
    DATA.mkdir(parents=True, exist_ok=True)
    sys.stdout = sys.stderr = open(DATA / "cabina.log", "a", encoding="utf-8", buffering=1)
    print(time.strftime("%Y-%m-%d %H:%M:%S"), "arranca Cabina", flush=True)
    asyncio.run(main())
