"""Analista: un chat con tu agente de inversiones desde la tablet (el botón debajo de Activos).

En config.json, un comando que entienda dos modos (se le agrega "historial" o "preguntar" al final):
  "analyst": {"command": "npx tsx scripts/mi-analista.ts", "cwd": "C:/ruta"}

  <command> historial   -> una línea JSON: {"mensajes": [{"role": "user"|"assistant", "content": "...", "at": "..."}]}
  <command> preguntar   -> lee la pregunta de stdin e imprime una línea JSON por evento mientras responde:
                           {"t": "estado", "v": "Buscando…"}, {"t": "texto", "v": "parte de la respuesta"},
                           {"t": "error", "v": "..."} y al final {"t": "fin"}. Guarda la conversación él mismo.
Sin "analyst" en config.json el botón no aparece. Una sola pregunta a la vez: cada una puede costar plata de API.
"""
import asyncio
import json
import subprocess
import time

from mod_investments import NO_WINDOW

hub = cfg = None
_busy = False
_proc = None
LIMIT = 2 ** 24  # el historial llega en una sola línea larga
MAX_PREGUNTA = 30_000
TOPE = 900  # segundos: un análisis largo con herramientas puede tardar varios minutos


def _src():
    return cfg.get("analyst") or {}


def _publish(**kw):
    # siempre un dict nuevo: el hub descarta lo que compara igual a lo último publicado
    hub.publish("analyst", dict(hub.state.get("analyst") or {}, configured=bool(_src().get("command")), **kw))


async def _run(arg, on_line, stdin=None):
    global _proc
    src = _src()
    _proc = await asyncio.create_subprocess_shell(
        f'{src["command"]} {arg}', cwd=src.get("cwd") or None, limit=LIMIT, creationflags=NO_WINDOW,
        stdin=asyncio.subprocess.PIPE if stdin is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE)
    if stdin is not None:
        _proc.stdin.write(stdin.encode("utf-8"))
        await _proc.stdin.drain()
        _proc.stdin.close()

    async def out():
        async for raw in _proc.stdout:
            line = raw.decode("utf-8", "replace").strip()
            if line.startswith("{"):
                on_line(json.loads(line))

    try:
        _, err, _ = await asyncio.wait_for(asyncio.gather(out(), _proc.stderr.read(), _proc.wait()), TOPE)
        return _proc.returncode, err.decode("utf-8", "replace")[-200:]
    except asyncio.TimeoutError:
        # en Windows matar la consola deja vivo a node: se corta el árbol entero
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(_proc.pid)], capture_output=True, creationflags=NO_WINDOW)
        return -1, "Se cortó: tardó más de 15 minutos."
    finally:
        _proc = None


async def _historial():
    got = {}
    code, err = await _run("historial", lambda d: got.update(d))
    if "mensajes" not in got:
        raise RuntimeError(got.get("v") or err or f"el comando salió con código {code}")
    return got["mensajes"]


async def _abrir():
    if _busy:
        return
    try:
        _publish(messages=await _historial(), error=None)
    except Exception as e:  # sin historial igual se puede preguntar
        _publish(error=str(e)[:160])


async def _preguntar(texto):
    global _busy
    texto = (texto or "").strip()[:MAX_PREGUNTA]
    if _busy or not texto:
        return
    _busy = True
    previos = list((hub.state.get("analyst") or {}).get("messages") or [])
    previos.append({"role": "user", "content": texto, "at": None})
    live, status, error, last = [], "Pensando…", None, 0.0

    def on_line(e):
        nonlocal status, error, last
        if e.get("t") == "texto":
            live.append(e.get("v") or "")
        elif e.get("t") == "estado":
            status = e.get("v") or status
        elif e.get("t") == "error":
            error = e.get("v")
        # ponytail: se publica el texto entero cada 0,3 s; si las respuestas crecen mucho, mandar solo lo nuevo
        if time.monotonic() - last > 0.3:
            last = time.monotonic()
            _publish(messages=previos, busy=True, live="".join(live), status=status, error=error)

    _publish(messages=previos, busy=True, live="", status=status, error=None)
    try:
        code, err = await _run("preguntar", on_line, stdin=texto)
        if code and not error:
            error = err or f"el comando salió con código {code}"
    except Exception as e:
        error = str(e)[:160]
    finally:
        _busy = False
    try:
        mensajes = await _historial()  # lo que quedó guardado, igual que en la web
    except Exception:
        mensajes = previos + ([{"role": "assistant", "content": "".join(live), "at": None}] if live else [])
    _publish(messages=mensajes, busy=False, live="", status="", error=error)


async def run(h, c):
    global hub, cfg
    hub, cfg = h, c
    _publish(messages=[], busy=False)


async def command(action, args):
    if not _src().get("command"):
        return
    if action == "open":
        await _abrir()
    elif action == "ask":
        await _preguntar(args.get("text"))
