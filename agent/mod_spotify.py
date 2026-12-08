"""Spotify con tu cuenta: busca y pone el tema en el Spotify de la PC. Necesita Premium.

Usa PKCE (no hay clave secreta). El Client ID y el permiso que das quedan en %LOCALAPPDATA%\\cabina\\config.json.
Conectar (una vez, desde la PC): http://127.0.0.1:47800/spotify/login
"""
import asyncio
import base64
import hashlib
import os
import secrets
import time
from urllib.parse import urlencode

import aiohttp
from aiohttp import web

REDIRECT = "http://127.0.0.1:47800/spotify/callback"
SCOPES = ("user-read-playback-state user-modify-playback-state playlist-read-private playlist-read-collaborative "
          "user-library-read user-library-modify")
# La cola (/me/player/queue) figura también con este permiso. Se pide al conectar pero no se exige (needs_login
# no lo mira): quien ya está conectado sigue igual. Si el log dice "spotify: cola 403", reconectar en /spotify/login.
QUEUE_SCOPE = " user-read-currently-playing"
ACCOUNTS, API = "https://accounts.spotify.com", "https://api.spotify.com/v1"
PLAYLIST_WORDS = ("playlist", "lista", "mix", "radio")

cfg = save = hub = None
verifier = None
access = {"token": None, "exp": 0.0}


def setup(c, s, h):
    global cfg, save, hub
    cfg, save, hub = c, s, h


def conf():
    return cfg.setdefault("spotify", {})


def connected():
    return bool(conf().get("client_id") and conf().get("refresh"))


def needs_login():
    """Sin cuenta, o conectada antes de pedir algún permiso nuevo (playlists, Me gusta)."""
    return not connected() or any(x not in conf().get("scope", "") for x in SCOPES.split())


def _local(request):
    if request.remote not in ("127.0.0.1", "::1"):
        raise web.HTTPForbidden()


def _page(text):
    return web.Response(content_type="text/html", text=(
        "<meta charset=utf-8><body style='font:20px system-ui;background:#0c0b09;color:#ece6d6;padding:40px'>" + text))


async def login(request):
    _local(request)
    global verifier
    cid = conf().get("client_id")
    if not cid:
        return _page("Falta el Client ID de tu app de Spotify.")
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    raise web.HTTPFound(f"{ACCOUNTS}/authorize?" + urlencode({
        "client_id": cid, "response_type": "code", "redirect_uri": REDIRECT, "scope": SCOPES + QUEUE_SCOPE,
        "code_challenge_method": "S256", "code_challenge": challenge}))


async def callback(request):
    _local(request)
    code = request.query.get("code")
    if not code or not verifier:
        return _page("Spotify no dio permiso: " + request.query.get("error", "sin código"))
    async with aiohttp.ClientSession() as http:
        async with http.post(f"{ACCOUNTS}/api/token", data={
                "grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT,
                "client_id": conf()["client_id"], "code_verifier": verifier}) as r:
            d = await r.json()
    if "refresh_token" not in d:
        return _page("No se pudo conectar: " + str(d.get("error_description") or d))
    conf()["refresh"] = d["refresh_token"]
    conf()["scope"] = d.get("scope", "")
    access.update(token=d["access_token"], exp=time.time() + d["expires_in"] - 60)
    save(cfg)
    return _page("Spotify conectado. Ya podés poner temas desde la tablet. Podés cerrar esta pestaña.")


async def _token(http):
    if access["token"] and time.time() < access["exp"]:
        return access["token"]
    async with http.post(f"{ACCOUNTS}/api/token", data={
            "grant_type": "refresh_token", "refresh_token": conf()["refresh"], "client_id": conf()["client_id"]}) as r:
        d = await r.json()
    if "access_token" not in d:
        raise RuntimeError("Spotify pide volver a conectar la cuenta")
    access.update(token=d["access_token"], exp=time.time() + d["expires_in"] - 60)
    if d.get("refresh_token"):  # Spotify a veces rota el permiso
        conf()["refresh"] = d["refresh_token"]
        save(cfg)
    return access["token"]


async def _api(http, method, path, **kw):
    headers = {"Authorization": "Bearer " + await _token(http)}
    async with http.request(method, API + path, headers=headers, **kw) as r:
        body = await r.json() if r.content_type == "application/json" else None
        return r.status, body


async def _device(http):
    """La PC si Spotify está abierto; si no, lo abre y espera a que aparezca."""
    for attempt in range(12):
        _, d = await _api(http, "GET", "/me/player/devices")
        devs = (d or {}).get("devices", [])
        pick = next((x for x in devs if x.get("is_active")), None) or \
            next((x for x in devs if x.get("type") == "Computer"), None) or (devs[0] if devs else None)
        if pick:
            return pick["id"]
        if attempt == 0:
            os.startfile("spotify:")
        await asyncio.sleep(1.5)
    return None


def _img(images, min_w=60):
    """La imagen más chica que igual se vea bien en la tablet."""
    images = sorted(images or [], key=lambda i: i.get("width") or 640)
    return next((i["url"] for i in images if (i.get("width") or 640) >= min_w), images[-1]["url"] if images else None)


def _track(t):
    return {"kind": "track", "uri": t["uri"], "album": t["album"]["uri"], "name": t["name"],
            "sub": ", ".join(a["name"] for a in t["artists"][:2]), "img": _img(t["album"].get("images"))}


def _list(p):
    owner = (p.get("owner") or {}).get("display_name") or ""
    count = (p.get("tracks") or p.get("items") or {}).get("total")
    sub = "Playlist" + (" · " + owner if owner else "") + (f" · {count} temas" if count else "")
    return {"kind": "playlist", "uri": p["uri"], "name": p["name"], "sub": sub, "img": _img(p.get("images"))}


async def search(http, q):
    _, d = await _api(http, "GET", "/search", params={"q": q, "type": "track,playlist", "limit": "10"})
    d = d or {}
    return ([_track(t) for t in (d.get("tracks") or {}).get("items", []) if t][:10] +
            [_list(p) for p in (d.get("playlists") or {}).get("items", []) if p][:6])


async def my_playlists(http):
    _, d = await _api(http, "GET", "/me/playlists", params={"limit": "50"})
    return [_list(p) for p in (d or {}).get("items", []) if p]


async def play_item(http, it):
    """Pone un tema (sigue con su disco) o una playlist en el Spotify de la PC. Devuelve el aviso."""
    import mod_music  # acá adentro: mod_music importa este módulo
    await mod_music.pause_current()
    body = {"context_uri": it["album"], "offset": {"uri": it["uri"]}} if it.get("kind") == "track" else {"context_uri": it["uri"]}
    dev = await _device(http)
    if not dev:
        return "No encontré Spotify abierto en la PC"
    status, _ = await _api(http, "PUT", "/me/player/play", params={"device_id": dev}, json=body)
    if status in (200, 202, 204):
        return "Spotify: " + it.get("name", "")
    if status == 403:
        return "Spotify necesita Premium para poner temas desde la tablet"
    return "Spotify no pudo reproducir (" + str(status) + ")"


async def play(q):
    """Buscador rápido: pone el primer resultado. Devuelve el aviso."""
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as http:
        items = await search(http, q)
        if any(w in q.lower() for w in PLAYLIST_WORDS):
            items = [i for i in items if i["kind"] == "playlist"] or items
        if not items:
            return "Spotify no encontró: " + q
        return await play_item(http, items[0])


# ---------- Me gusta y Radio del tema que suena ----------
track_cache = {}  # "título|artista" -> {"id", "liked", "name", "artist", "artist_id"}
_fetching = set()


def track_state(title, artist):
    """Para la tarjeta de música: si el tema está en tus Me gusta. Lo busca una vez por tema, en segundo plano."""
    key = f"{title}|{artist}"
    if key in track_cache:
        return dict(track_cache[key])  # copia: si cambia el corazón, la tablet ve la diferencia
    if key not in _fetching and not needs_login():
        _fetching.add(key)
        asyncio.ensure_future(_fetch_track(key))
    return None


async def _now(http):
    _, d = await _api(http, "GET", "/me/player/currently-playing")
    it = (d or {}).get("item")
    return it if it and it.get("type") == "track" else None


async def _fetch_track(key):
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as http:
            _, pl = await _api(http, "GET", "/me/player")
            it = (pl or {}).get("item")
            if not it or it.get("type") != "track":
                return
            _, c = await _api(http, "GET", "/me/tracks/contains", params={"ids": it["id"]})
            if len(track_cache) > 50:
                track_cache.pop(next(iter(track_cache)))
            track_cache[key] = {"id": it["id"], "liked": bool(c and c[0]), "name": it["name"],
                                "artist": it["artists"][0]["name"], "shuffle": bool(pl.get("shuffle_state"))}
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError, KeyError, IndexError):
        pass
    finally:
        _fetching.discard(key)


# ---------- Cola: lo que sigue ----------
_q = {"key": None, "ts": 0.0, "busy": False, "status": None}


def queue_tick(key):
    """Para la pestaña Música. key: el tema que suena en Spotify, o None si no suena Spotify.
    Pide la cola al cambiar de tema y cada 30 s (la cola cambia sin que cambie el tema), solo si alguien la mira."""
    if key is None:  # al volver a Spotify se pide de nuevo
        _q["key"] = None
        return
    watched = any("music.queue" in subs for subs in hub.clients.values())
    if _q["busy"] or not watched or (key == _q["key"] and time.time() - _q["ts"] < 30):
        return
    _q.update(key=key, ts=time.time(), busy=True)
    asyncio.ensure_future(_fetch_queue())


async def _fetch_queue():
    try:
        await asyncio.sleep(1.5)  # recién cambió el tema: Spotify tarda un instante en mover la cola
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as http:
            status, d = await _api(http, "GET", "/me/player/queue")
        if status != _q["status"]:  # una línea por cambio (la primera también), no una cada 30 s
            print("spotify: cola", status, flush=True)
        _q["status"] = status
        if status != 200:  # un 429 o un 5xx pasajero no esconde la tira: queda la última cola buena
            return
        d = d or {}
        seen, out = {(d.get("currently_playing") or {}).get("id")}, []
        for t in d.get("queue") or []:  # sin podcasts (no traen disco) ni el mismo tema repetido
            if t and t.get("type") == "track" and t.get("id") not in seen:
                seen.add(t["id"])
                out.append({"name": t["name"], "sub": ", ".join(a["name"] for a in t["artists"][:2]),
                            "img": _img(t["album"].get("images"), 100)})
        hub.publish("music.queue", out[:5])
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError, KeyError):
        pass
    finally:
        _q["busy"] = False


async def toggle_shuffle(http):
    _, pl = await _api(http, "GET", "/me/player")
    if not pl:
        return "Spotify no está sonando"
    new = not pl.get("shuffle_state")
    status, _ = await _api(http, "PUT", "/me/player/shuffle", params={"state": "true" if new else "false"})
    if status not in (200, 202, 204):
        return "Spotify no pudo cambiar el aleatorio (" + str(status) + ")"
    for v in track_cache.values():
        v["shuffle"] = new
    return "Aleatorio activado" if new else "Aleatorio desactivado"


async def toggle_like(http):
    it = await _now(http)
    if not it:
        return "Spotify no está sonando"
    _, c = await _api(http, "GET", "/me/tracks/contains", params={"ids": it["id"]})
    liked = bool(c and c[0])
    status, _ = await _api(http, "DELETE" if liked else "PUT", "/me/tracks", params={"ids": it["id"]})
    if status not in (200, 201, 204):
        return "Spotify no pudo guardar el tema (" + str(status) + ")"
    for v in track_cache.values():
        if v["id"] == it["id"]:
            v["liked"] = not liked
    return ("Sacado de tus Me gusta: " if liked else "Guardado en tus Me gusta: ") + it["name"]


DEEZER = "https://api.deezer.com"


async def _deezer(http, path, **params):
    """API pública de Deezer (sin cuenta). Solo se le manda el nombre del artista."""
    async with http.get(DEEZER + path, params=params) as r:
        return await r.json(content_type=None)


async def _find(http, title, artist):
    """El mismo tema en Spotify: primero búsqueda exacta, después libre."""
    for q in (f'track:"{title}" artist:"{artist}"', f"{title} {artist}"):
        _, d = await _api(http, "GET", "/search", params={"q": q, "type": "track", "limit": "1"})
        items = [x for x in ((d or {}).get("tracks") or {}).get("items", []) if x]
        if items:
            return items[0]["uri"]
    return None


async def _play(http, dev, body):
    status, _ = await _api(http, "PUT", "/me/player/play", params={"device_id": dev}, json=body)
    return status in (200, 202, 204)


async def radio(http):
    """Temas del mismo estilo que el que suena. Spotify ya no da géneros ni recomendaciones a apps nuevas:
    1) la radio de Deezer de ese artista (artistas parecidos), buscada tema por tema en Spotify;
    2) si no, una playlist "Top 100" del género (según Deezer), en aleatorio;
    3) si no, temas del artista."""
    it = await _now(http)
    if not it:
        return "Spotify no está sonando"
    name = it["artists"][0]["name"]
    dev = await _device(http)
    if not dev:
        return "No encontré Spotify abierto en la PC"
    dz = genre = None
    try:
        found = (await _deezer(http, "/search/artist", q=name, limit=1)).get("data") or []
        dz = found[0] if found else None
        if dz:
            tracks = (await _deezer(http, f"/artist/{dz['id']}/radio", limit=40)).get("data") or []
            same = [t for t in tracks if t["artist"]["name"].lower() == name.lower()][:2]  # radio, no discografía
            tracks = same + [t for t in tracks if t["artist"]["name"].lower() != name.lower()][:28]
            sem = asyncio.Semaphore(5)

            async def one(t):
                async with sem:
                    return await _find(http, t["title"], t["artist"]["name"])
            uris = list(dict.fromkeys(u for u in await asyncio.gather(*(one(t) for t in tracks)) if u and u != it["uri"]))
            print(time.strftime("%H:%M:%S"), "radio:", name, "| deezer", len(tracks), "| en spotify", len(uris), flush=True)
            if len(uris) >= 5 and await _play(http, dev, {"uris": uris}):
                return f"Radio de {name}: {len(uris)} temas del mismo estilo"
            top = (await _deezer(http, f"/artist/{dz['id']}/top", limit=1)).get("data") or []
            if top:
                album = await _deezer(http, f"/album/{top[0]['album']['id']}")
                genre = (((album.get("genres") or {}).get("data")) or [{}])[0].get("name")
    except (aiohttp.ClientError, asyncio.TimeoutError, KeyError, IndexError, ValueError) as e:
        print("   deezer:", repr(e), flush=True)
    if genre:
        _, d = await _api(http, "GET", "/search", params={"q": "top 100 " + genre, "type": "playlist", "limit": "10"})
        pls = [x for x in ((d or {}).get("playlists") or {}).get("items", []) if x
               and ((x.get("tracks") or x.get("items") or {}).get("total") or 0) >= 40 and (x.get("owner") or {}).get("id") != "spotify"]
        print("   top 100", genre, "| playlists", len(pls), flush=True)
        for pl in pls[:3]:
            if await _play(http, dev, {"context_uri": pl["uri"]}):
                await _api(http, "PUT", "/me/player/shuffle", params={"state": "true"})
                return f"Top 100 {genre}: {pl['name']}"
    _, d = await _api(http, "GET", "/search", params={"q": f'artist:"{name}"', "type": "track", "limit": "10"})
    uris = [t["uri"] for t in ((d or {}).get("tracks") or {}).get("items", []) if t and t["id"] != it["id"]]
    if uris and await _play(http, dev, {"uris": uris}):
        return "No encontré música parecida: pongo temas de " + name
    return "No encontré música parecida a " + name


async def command(action, args):
    """Ventana de Spotify de la tablet: buscar, ver tus playlists, poner, conectar."""
    import mod_claude
    if action == "login":  # abre la página de permiso en el navegador de la PC
        os.startfile("http://127.0.0.1:47800/spotify/login")
        mod_claude.toast("Aceptá el permiso de Spotify en la PC", sound=False)
        return
    if needs_login():
        if action in ("like", "radio", "shuffle"):  # falta el permiso nuevo: se pide en la PC
            os.startfile("http://127.0.0.1:47800/spotify/login")
            mod_claude.toast("Aceptá el permiso nuevo de Spotify en la PC", sound=False)
        hub.publish("spotify", {"mode": action, "login": True, "items": []})
        return
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=40)) as http:
            if action == "search":
                q = (args.get("q") or "").strip()[:120]
                hub.publish("spotify", {"mode": "search", "q": q, "items": await search(http, q) if q else []})
            elif action == "lists":
                hub.publish("spotify", {"mode": "lists", "items": await my_playlists(http)})
            elif action == "play":
                mod_claude.toast(await play_item(http, args), sound=False)
            elif action == "like":
                mod_claude.toast(await toggle_like(http), sound=False)
            elif action == "radio":
                mod_claude.toast(await radio(http), sound=False)
            elif action == "shuffle":
                mod_claude.toast(await toggle_shuffle(http), sound=False)
    except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError, KeyError) as e:
        hub.publish("spotify", {"mode": action, "error": str(e)[:100], "items": []})


ROUTES = [web.get("/spotify/login", login), web.get("/spotify/callback", callback)]
