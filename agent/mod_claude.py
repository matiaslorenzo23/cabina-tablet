"""Claude Code: sesiones en vivo, límite de uso y permisos/avisos que llegan por hooks."""
import asyncio
import ctypes
import json
import os
import secrets
import time
from collections import deque
from datetime import datetime
from pathlib import Path

import aiohttp
import psutil
from aiohttp import web

HOME = Path.home() / ".claude"
PROJECTS = HOME / "projects"
ACTIVE_SECS = 6 * 3600   # sesiones tocadas en las últimas 6 h
STALL_SECS = 90          # "trabajando" sin escribir nada en 90 s = quieto
AWAY_SECS = 60           # sin teclado ni mouse en 60 s = estás lejos de la PC
WAIT_AWAY = 110          # lejos de la PC: cuánto espera un permiso a la tablet
WAIT_HERE = 25           # en la PC: la tablet también lo muestra, pero suelta antes

hub = None
sessions = {}   # Path -> Session
pending = {}    # id -> {"info": dict, "fut": Future}
toasts = deque(maxlen=5)
usage = {}
open_id = None  # sesión abierta en la tablet
outbox = {}     # id de sesión -> mensajes de la tablet para cuando Claude termine el turno
waiting = {}    # id de sesión -> Future: el hook Stop espera tu respuesta desde la tablet
REPLY_MAX = 1800  # cuánto puede esperar una sesión tu respuesta (si volvés a la PC, suelta antes)


class Session:
    def __init__(self, path):
        self.path, self.offset = path, 0
        self.title = self.first_prompt = self.cwd = None
        self.state, self.last, self.ts = "esperando", "", 0.0
        self.uses = {}  # id de herramienta -> (nombre, entrada) (para saber qué permiso se respondió)
        self.results = deque(maxlen=20)  # (cuándo, (nombre, entrada)) de cada herramienta que terminó
        self.msgs = deque(maxlen=40)

    def feed(self):
        """Lee solo lo nuevo del archivo (las sesiones largas pesan varios MB)."""
        size = self.path.stat().st_size
        if size < self.offset:
            self.offset = 0
        if size == self.offset:
            return False
        with open(self.path, "rb") as f:
            f.seek(self.offset)
            chunk = f.read()
        end = chunk.rfind(b"\n") + 1
        self.offset += end
        for line in chunk[:end].splitlines():
            try:
                self._entry(json.loads(line))
            except (ValueError, AttributeError, TypeError):
                pass
        return end > 0

    def _entry(self, o):
        t = o.get("type")
        if t == "ai-title":
            self.title = o.get("aiTitle")
            return
        if t not in ("user", "assistant") or o.get("isSidechain") or o.get("isMeta"):
            return
        self.cwd = o.get("cwd") or self.cwd
        if o.get("timestamp"):
            self.ts = datetime.fromisoformat(o["timestamp"].replace("Z", "+00:00")).timestamp()
        m = o.get("message") or {}
        c = m.get("content")
        if t == "user":
            for x in c if isinstance(c, list) else []:
                if isinstance(x, dict) and x.get("type") == "tool_result":  # esa herramienta ya se respondió
                    # con la hora del transcript, no la de lectura: un resultado viejo leído tarde no es "nuevo"
                    self.results.append((self.ts, self.uses.pop(x.get("tool_use_id"), None)))
            text = c if isinstance(c, str) else " ".join(
                x.get("text", "") for x in (c or []) if isinstance(x, dict) and x.get("type") == "text")
            if text.strip() and not text.lstrip().startswith("<"):
                self.msgs.append({"who": "tu", "text": text[:600]})
                self.first_prompt = self.first_prompt or text[:80]
            self.state = "trabajando"
            return
        for x in c or []:
            if x.get("type") == "text" and x.get("text", "").strip():
                self.last = x["text"]
                self.msgs.append({"who": "claude", "text": x["text"][:600]})
            elif x.get("type") == "tool_use":
                self.uses[x.get("id")] = (x.get("name"), x.get("input") or {})
                self.msgs.append({"who": "tool", "text": tool_summary(x.get("name"), x.get("input") or {})})
        self.state = "esperando" if m.get("stop_reason") == "end_turn" else "trabajando"

    def summary(self, now):
        state = self.state
        if any(p["info"]["session"] == self.path.stem for p in pending.values()):
            state = "permiso"
        elif self.path.stem in waiting:
            state = "responde"
        elif state == "trabajando" and now - self.path.stat().st_mtime > STALL_SECS:
            state = "quieto"
        return {"id": self.path.stem, "title": self.title or self.first_prompt or "Sesión",
                "project": Path(self.cwd).name if self.cwd else "", "state": state,
                "last": self.last[:160], "ts": round(self.ts), "queued": len(outbox.get(self.path.stem, []))}


def tool_summary(name, inp):
    if name == "Bash":
        return "$ " + str(inp.get("command", ""))[:120]
    if "file_path" in inp:
        return f"{name} · {Path(str(inp['file_path'])).name}"
    return str(name)


def answered_at_pc(p, s):
    """Esta misma herramienta ya terminó: lo respondiste en la PC. Se compara nombre y entrada completa
    (el hook puede traer claves de más): con solo el resumen, en dos Edit seguidos al mismo archivo el
    resultado del primero cerraba el permiso del segundo, que desaparecía de la tablet."""
    name, inp = p["body"].get("tool_name"), p["body"].get("tool_input") or {}
    return any(t > p["t"] and used and used[0] == name and all(inp.get(k) == v for k, v in used[1].items())
               for t, used in s.results)


def idle_secs():
    class LII(ctypes.Structure):
        _fields_ = [("cbSize", ctypes.c_uint), ("dwTime", ctypes.c_uint)]
    li = LII(ctypes.sizeof(LII), 0)
    ctypes.windll.user32.GetLastInputInfo(ctypes.byref(li))
    return ((ctypes.windll.kernel32.GetTickCount() - li.dwTime) & 0xFFFFFFFF) / 1000


def away():
    """Lejos de la PC, o corriendo con el volante (iRacing no mueve teclado ni mouse)."""
    if idle_secs() >= AWAY_SECS:
        return True
    return any(p.info["name"] == "iRacingSim64DX11.exe" for p in psutil.process_iter(["name"]))


def remote_ids():
    """Sesiones con Remote Control conectado: Claude Code anota bridgeSessionId en ~/.claude/sessions/<pid>.json."""
    ids = set()
    for f in (HOME / "sessions").glob("*.json"):
        try:
            d = json.loads(f.read_text(encoding="utf-8"))
            if isinstance(d.get("bridgeSessionId"), str) and psutil.pid_exists(d["pid"]):
                ids.add(d["sessionId"])
        except (OSError, ValueError, KeyError, TypeError):
            pass
    return ids


def publish():
    now = time.time()
    rc = remote_ids()
    lst = sorted((dict(s.summary(now), rc=s.path.stem in rc) for s in sessions.values()), key=lambda x: -x["ts"])[:8]
    hub.publish("claude", {"sessions": lst, "usage": usage})
    s = next((s for s in sessions.values() if s.path.stem == open_id), None)
    hub.publish("claude.conv", {"id": open_id, "title": s.summary(now)["title"], "msgs": list(s.msgs)} if s else None)


def publish_alerts():
    hub.publish("alerts", {"perm": [p["info"] for p in pending.values()], "toasts": list(toasts)})


def toast(text, sound=True):
    toasts.append({"id": secrets.token_hex(4), "text": text, "sound": sound, "ts": round(time.time())})
    publish_alerts()


def parse_usage(d):
    """Ventanas de /api/oauth/usage; Fable tiene su semanal aparte, en limits[] (kind weekly_scoped)."""
    u = {k: {"pct": round(v["utilization"]), "resets": v.get("resets_at")}
         for k, v in d.items() if isinstance(v, dict) and v.get("utilization") is not None}
    for l in d.get("limits") or []:
        name = str(((l.get("scope") or {}).get("model") or {}).get("display_name") or "")
        if l.get("kind") == "weekly_scoped" and name.lower().startswith("fable") and l.get("percent") is not None:
            u["fable"] = {"pct": round(l["percent"]), "resets": l.get("resets_at")}
    return u


async def usage_loop():
    """Mismo dato que /usage de Claude Code (límite de 5 h, semanal y el semanal de Fable)."""
    global usage
    async with aiohttp.ClientSession() as http:
        while True:
            try:
                cred = json.loads((HOME / ".credentials.json").read_text("utf-8"))["claudeAiOauth"]
                async with http.get("https://api.anthropic.com/api/oauth/usage?skip_spend=1",  # misma lectura que /usage
                                    headers={"Authorization": "Bearer " + cred["accessToken"],
                                             "anthropic-beta": "oauth-2025-04-20"},
                                    timeout=aiohttp.ClientTimeout(total=15)) as r:
                    if r.status == 200:
                        usage = parse_usage(await r.json())
            except Exception:
                pass  # sin red o formato nuevo: la tablet solo no muestra el límite
            await asyncio.sleep(180)


async def run(h):
    global hub
    hub = h
    asyncio.ensure_future(usage_loop())
    last_scan = 0
    while True:
        now = time.time()
        if now - last_scan > 20:
            for p in PROJECTS.glob("*/*.jsonl"):
                try:
                    if p not in sessions and now - p.stat().st_mtime < ACTIVE_SECS:
                        sessions[p] = Session(p)
                except OSError:
                    pass
            last_scan = now
        for p, s in list(sessions.items()):
            try:
                if now - p.stat().st_mtime > ACTIVE_SECS:
                    del sessions[p]
                else:
                    s.feed()
            except OSError:
                sessions.pop(p, None)
        # si lo respondiste en la PC, el cartel de la tablet se cierra solo
        for p in list(pending.values()):
            s = next((s for s in sessions.values() if s.path.stem == p["info"]["session"]), None)
            if s and answered_at_pc(p, s) and not p["fut"].done():
                p["why"] = "respondido en la PC"
                p["fut"].set_result(None)
        publish()
        await asyncio.sleep(1)


async def command(action, args):
    global open_id
    if action == "open":
        open_id = args.get("id")
        publish()
    elif action == "decide":
        p = pending.get(args.get("id"))
        if p and not p["fut"].done():
            p["why"] = "tablet: " + str(args.get("choice"))
            p["fut"].set_result(_decision(p, args))
    elif action in ("send", "release"):
        sid, text = args.get("id"), (args.get("text") or "").strip()[:4000]
        fut = waiting.get(sid)
        if fut and not fut.done():  # la sesión te está esperando: sigue ya
            fut.set_result(text if action == "send" else None)
        elif action == "send" and text:  # está trabajando: le llega cuando termine el turno
            outbox.setdefault(sid, []).append(text)
            toast("Se lo paso a Claude cuando termine lo que está haciendo", sound=False)
        publish()


# --- Endpoints que llama hook.py (solo desde esta PC) ---
def _local(request):
    if request.remote not in ("127.0.0.1", "::1"):
        raise web.HTTPForbidden()


async def _body(request):
    """JSON del hook. Si no viene en UTF-8 (Windows), se lee en cp1252 en vez de fallar."""
    raw = await request.read()
    try:
        return json.loads(raw.decode("utf-8"))
    except UnicodeDecodeError:
        return json.loads(raw.decode("cp1252", errors="replace"))


def _project(body):
    return Path(body.get("cwd") or "").name


def _suggestion_label(s):
    """El texto de la opción "Sí, y no volver a preguntar…" que muestra Claude Code, en castellano."""
    t = s.get("type")
    if t == "addRules":
        rules = ", ".join(f"{r.get('toolName')}({r['ruleContent']})" if r.get("ruleContent") else str(r.get("toolName"))
                          for r in s.get("rules", []))
        return "Sí, y no volver a preguntar por " + rules
    if t == "setMode":
        return {"acceptEdits": "Sí, y aceptar todas las ediciones de esta sesión",
                "bypassPermissions": "Sí, y no preguntar más en esta sesión"}.get(s.get("mode"), "Sí, y pasar a modo " + str(s.get("mode")))
    if t == "addDirectories":
        return "Sí, y permitir siempre en " + ", ".join(s.get("directories", []))
    return "Sí, y recordarlo"


def _choices(tool, inp, suggestions):
    """Las mismas opciones que muestra la terminal."""
    if tool == "AskUserQuestion":  # Claude te pregunta algo con opciones
        return {"kind": "ask", "questions": [
            {"q": x.get("question", ""), "header": x.get("header", ""), "multi": bool(x.get("multiSelect")),
             "options": [{"label": o.get("label", ""), "desc": o.get("description", "")} for o in x.get("options", [])]}
            for x in inp.get("questions", [])]}
    return {"kind": "perm", "always": [_suggestion_label(s) for s in suggestions or []]}


def _decision(p, args):
    """Lo que elegiste en la tablet, en el formato que entiende Claude Code."""
    choice, body = args.get("choice"), p["body"]
    if choice == "always":
        sug = (body.get("permission_suggestions") or [])[int(args.get("index", 0))]
        return {"behavior": "allow", "updatedPermissions": [sug]}
    if choice == "answers":  # respuestas a una pregunta de Claude: van dentro de la misma herramienta
        return {"behavior": "allow", "updatedInput": dict(body.get("tool_input") or {}, answers=args.get("answers") or {})}
    if choice == "deny":
        msg = (args.get("message") or "").strip()
        return {"behavior": "deny", "message": msg or "Denegado desde la tablet (Cabina)."}
    if choice == "pc":  # que lo pregunte en la PC
        return None
    return {"behavior": "allow"}


async def hook_permission(request):
    _local(request)
    body = await _body(request)
    tool, inp = body.get("tool_name", ""), body.get("tool_input") or {}
    info = {"id": secrets.token_hex(6), "session": body.get("session_id", ""), "project": _project(body),
            "tool": tool, "detail": tool_summary(tool, inp), "ts": round(time.time()),
            "choices": _choices(tool, inp, body.get("permission_suggestions"))}
    lejos = away() or bool(body.get("_test"))  # "_test": prueba desde esta PC (endpoint solo local)
    print(time.strftime("%H:%M:%S"), "permiso:", info["id"], info["project"], info["detail"][:70],
          "| tablets:", len(hub.remote), "| lejos:", lejos, flush=True)
    if not hub.remote:
        return web.json_response({"decision": None})
    info["wait"] = WAIT_AWAY if lejos else WAIT_HERE
    fut = asyncio.get_running_loop().create_future()
    p = pending[info["id"]] = {"info": info, "fut": fut, "t": time.time(), "body": body, "why": "sin respuesta"}
    publish_alerts()
    try:
        decision = await asyncio.wait_for(fut, info["wait"])
    except asyncio.TimeoutError:
        decision = None  # nadie respondió: queda la pregunta de la terminal
    finally:
        pending.pop(info["id"], None)
        publish_alerts()
    print(time.strftime("%H:%M:%S"), "permiso respondido:", info["id"], p["why"], decision, flush=True)
    return web.json_response({"decision": decision})


def _as_reason(texts):
    return "Mensaje del usuario desde la tablet (Cabina), tomalo como su próximo pedido:\n" + "\n".join(texts)


async def hook_stop(request):
    """Fin de turno: entrega lo que mandaste desde la tablet, o espera tu respuesta si estás lejos."""
    _local(request)
    body = await _body(request)
    sid, project = body.get("session_id", ""), _project(body)
    if outbox.get(sid):
        texts = outbox.pop(sid)
        print(time.strftime("%H:%M:%S"), "entrego mensaje de la tablet a", project, flush=True)
        publish()
        return web.json_response({"block": _as_reason(texts)})
    if not (hub.remote and away()):
        return web.json_response({})
    toast(f"Claude terminó · {project} · podés responderle desde la tablet")
    fut = asyncio.get_running_loop().create_future()
    waiting[sid] = fut
    publish()
    reply, t0 = None, time.time()
    try:
        while time.time() - t0 < REPLY_MAX and not fut.done():
            if not away():  # volviste a la PC: la sesión queda libre para que escribas ahí
                break
            await asyncio.sleep(1)
        reply = fut.result() if fut.done() else None
    finally:
        waiting.pop(sid, None)
        publish()
    print(time.strftime("%H:%M:%S"), "fin de turno", project, "| respuesta:", bool(reply), flush=True)
    return web.json_response({"block": _as_reason([reply])} if reply else {})


ROUTES = [web.post("/api/claude/permission", hook_permission), web.post("/api/claude/stop", hook_stop)]
