"""Música: lo que suena en Windows (Spotify o cualquier reproductor) y sus controles."""
import asyncio
import base64
import datetime as dt
import os
import re
import time
from urllib.parse import quote, quote_plus

import aiohttp
from aiohttp import web

import mod_claude
import mod_spotify

from winrt.windows.media.control import (
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
)
from winrt.windows.storage.streams import Buffer, InputStreamOptions

_manager = None
_art_cache = ("", None)  # (clave del tema, data URL)


async def _session():
    global _manager
    if _manager is None:
        _manager = await Manager.request_async()
    return _manager.get_current_session()


async def _art(props, key):
    global _art_cache
    if _art_cache[0] == key:
        return _art_cache[1]
    url = None
    if props.thumbnail:
        try:
            stream = await props.thumbnail.open_read_async()
            buf = Buffer(stream.size)
            await stream.read_async(buf, stream.size, InputStreamOptions.READ_AHEAD)
            raw = bytes(memoryview(buf))
            mime = "image/png" if raw[:4] == b"\x89PNG" else "image/jpeg"
            url = f"data:{mime};base64," + base64.b64encode(raw).decode()
        except OSError:
            pass
    _art_cache = (key, url)
    return url


def app_name(aumid):
    """"SpotifyAB.SpotifyMusic_...!Spotify" (Spotify de la Microsoft Store) -> "Spotify"."""
    base = aumid.split("!")[0].split(".")[0]
    return "Spotify" if base.lower().startswith("spotify") else base


async def snapshot():
    s = await _session()
    if not s:
        return {"active": False}
    props = await s.try_get_media_properties_async()
    tl = s.get_timeline_properties()
    playing = s.get_playback_info().playback_status == Status.PLAYING
    pos = tl.position.total_seconds()
    if playing:  # Windows actualiza la posición cada tanto: la corrijo con el reloj
        pos += (dt.datetime.now(dt.timezone.utc) - tl.last_updated_time).total_seconds()
    key = f"{props.artist}|{props.title}"
    return {
        "active": True,
        "app": app_name(s.source_app_user_model_id),
        "title": props.title,
        "artist": props.artist,
        "art": await _art(props, key),
        "playing": playing,
        "dur": round(tl.end_time.total_seconds()),
        # sonando: mando cuándo "empezó" el tema (no cambia mientras suena, así no hay
        # un mensaje por segundo) y la tablet calcula la barra con su reloj
        "start": round(time.time() - pos) if playing else None,
        "pos": None if playing else round(pos),
        # Spotify: si el tema está en tus Me gusta (para el corazón)
        "sp": (mod_spotify.track_state(props.title, props.artist) or {})
        if s.source_app_user_model_id.lower().startswith("spotify") and mod_spotify.connected() else None,
    }


async def all_sessions():
    """Todo lo que está sonando o pausado en Windows (cada reproductor o pestaña con controles)."""
    await _session()
    out = []
    for s in _manager.get_sessions():
        try:
            props = await s.try_get_media_properties_async()
        except OSError:
            continue
        out.append({"app": s.source_app_user_model_id.split("!")[0].split(".")[0], "title": props.title,
                    "playing": s.get_playback_info().playback_status == Status.PLAYING})
    return out


# ---------- Anuncios de YouTube (los informa la extensión "Cabina · YouTube" de Brave) ----------
yt = {"ad": False, "skippable": False, "ts": 0.0, "skip_until": 0.0,
      "next": [], "next_for": None, "next_ts": 0.0}  # lo que sigue, y con qué título sonando lo informó
_title = None  # el título que suena ahora, según Windows


async def yt_state(request):
    """La extensión manda el estado del anuncio; si pediste saltarlo desde la tablet, se lo dice."""
    if request.remote not in ("127.0.0.1", "::1"):
        raise web.HTTPForbidden()
    d = await request.json()
    yt.update(ad=bool(d.get("ad")), skippable=bool(d.get("skippable")), ts=time.time())
    if isinstance(d.get("next"), list):  # solo lo manda la pestaña que está sonando
        # viene de la página: texto recortado y miniaturas solo de YouTube
        yt.update(next_for=_title, next_ts=time.time(), next=[
            {"name": str(x.get("name"))[:120], "sub": str(x.get("sub") or "")[:80],
             "img": x["img"] if str(x.get("img")).startswith("https://i.ytimg.com/") else None}
            for x in d["next"][:5] if isinstance(x, dict) and x.get("name")])
    skip = yt["skippable"] and time.time() < yt["skip_until"]
    if skip:
        yt["skip_until"] = 0.0
    return web.json_response({"skip": skip})


ROUTES = [web.post("/api/yt", yt_state)]


async def run(hub):
    global _title
    while True:
        try:
            snap = await snapshot()
            hub.publish("music", snap)
            _title = snap.get("title") if snap.get("active") else None
            # Lo que sigue: de Spotify si suena Spotify; si no, lo que informó la extensión de YouTube para este
            # título (o hace instantes: al cambiar de video, el título y la lista no llegan a la vez).
            if snap.get("sp") is not None:
                mod_spotify.queue_tick(f'{snap["title"]}|{snap["artist"]}')
            else:
                mod_spotify.queue_tick(None)
                ours = _title and (_title == yt["next_for"] or time.time() - yt["next_ts"] < 15)
                hub.publish("music.queue", yt["next"] if ours else [])
            if time.time() - yt["ts"] > 3:  # la pestaña se cerró o terminó el anuncio sin avisar
                yt.update(ad=False, skippable=False)
            hub.publish("yt", {"ad": yt["ad"], "skippable": yt["skippable"]})
        except Exception as e:  # el reproductor se cerró a mitad de lectura
            hub.publish("music", {"active": False, "error": str(e)[:80]})
        await asyncio.sleep(1)


async def pause_current():
    """Pausa todo lo que esté sonando (Spotify, YouTube u otra pestaña), no solo lo principal."""
    await _session()
    for s in _manager.get_sessions():
        try:
            if s.get_playback_info().playback_status == Status.PLAYING:
                await s.try_pause_async()
        except OSError:
            pass


YT_ID = re.compile(r'"videoId":"([\w-]{11})"')


async def play(source, q):
    """YouTube: abre el primer resultado y arranca solo. Spotify: abre la búsqueda en la app."""
    q = (q or "").strip()[:120]
    if not q:
        return
    await pause_current()  # para no superponer dos audios
    if source == "spotify":
        if not mod_spotify.needs_login() or mod_spotify.connected():
            try:
                mod_claude.toast(await mod_spotify.play(q), sound=False)
            except (aiohttp.ClientError, asyncio.TimeoutError, RuntimeError, KeyError) as e:
                mod_claude.toast("Spotify: " + str(e)[:80], sound=False)
        else:  # sin cuenta conectada: abre la búsqueda en la app
            os.startfile("spotify:search:" + quote(q))
        return
    url = "https://www.youtube.com/results?search_query=" + quote_plus(q)
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10)) as http:
            async with http.get(url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36",
                                              "Accept-Language": "es-AR,es;q=0.9"}) as r:
                m = YT_ID.search(await r.text())
        if m:
            url = "https://www.youtube.com/watch?v=" + m.group(1)
    except (aiohttp.ClientError, asyncio.TimeoutError):
        pass  # sin resultado: queda la página de búsqueda
    os.startfile(url)


async def command(action, args):
    if action == "skip":  # la extensión lo toma en su próximo aviso (menos de 1 s)
        yt["skip_until"] = time.time() + 5
        return
    if action == "play":
        await play(args.get("source"), args.get("q"))
        return
    s = await _session()
    if not s:
        return
    fn = {
        "toggle": s.try_toggle_play_pause_async,
        "next": s.try_skip_next_async,
        "prev": s.try_skip_previous_async,
    }.get(action)
    if fn:
        await fn()
