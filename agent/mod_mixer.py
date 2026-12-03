"""Mezclador: volumen general y por app (sesiones de audio de Windows), con la página que suena en cada una.

Windows maneja el volumen por programa, no por pestaña: todas las pestañas de Brave comparten su barra.
"""
import asyncio
import sys

sys.coinit_flags = 0  # COM en modo MTA, compatible con winrt (música)
from pycaw.pycaw import AudioUtilities  # noqa: E402

import mod_music  # noqa: E402

NAMES = {"msedge": "Edge", "iracingsim64dx11": "iRacing", "simhubwpf": "SimHub"}
_speakers = None
hub = None


def pretty(exe):
    base = exe.rsplit(".", 1)[0]
    return NAMES.get(base.lower(), base[:1].upper() + base[1:])


def speakers():
    global _speakers
    if _speakers is None:
        _speakers = AudioUtilities.GetSpeakers().EndpointVolume
    return _speakers


def sessions():
    """{nombre de proceso: [sesiones]} de las apps que tienen audio abierto."""
    out = {}
    for s in AudioUtilities.GetAllSessions():
        if s.Process:
            out.setdefault(s.Process.name(), []).append(s)
    return out


def match(exe, token):
    """El reproductor de música (p. ej. "Brave", "Spotify") es el proceso que empieza con ese nombre."""
    return bool(token) and exe.lower().startswith(token.lower()[:5])


async def snapshot():
    pages = await mod_music.all_sessions()
    apps = []
    for exe, ss in sorted(sessions().items()):
        v = ss[0].SimpleAudioVolume
        apps.append({"exe": exe, "name": pretty(exe), "vol": round(v.GetMasterVolume() * 100), "mute": bool(v.GetMute()),
                     "pages": [p["title"] for p in pages if match(exe, p["app"])][:2]})
    sp = speakers()
    return {"master": {"vol": round(sp.GetMasterVolumeLevelScalar() * 100), "mute": bool(sp.GetMute())},
            "apps": apps[:7]}


async def run(h):
    global hub
    hub = h
    while True:
        try:
            hub.publish("mixer", await snapshot())
        except OSError as e:  # dispositivo de audio cambiado: se vuelve a pedir
            global _speakers
            _speakers = None
            print("mixer:", repr(e), flush=True)
        await asyncio.sleep(1)


async def command(action, args):
    vol = args.get("vol")
    if args.get("master"):
        sp = speakers()
        if action == "set" and vol is not None:
            sp.SetMasterVolumeLevelScalar(max(0, min(100, vol)) / 100, None)
        elif action == "mute":
            sp.SetMute(int(not sp.GetMute()), None)
    else:
        for exe, ss in sessions().items():
            if exe != args.get("exe") and not match(exe, args.get("app")):
                continue
            for s in ss:
                v = s.SimpleAudioVolume
                if action == "set" and vol is not None:
                    v.SetMasterVolume(max(0, min(100, vol)) / 100, None)
                elif action == "mute":
                    v.SetMute(int(not v.GetMute()), None)
    if hub:  # respuesta inmediata, sin esperar la vuelta de 1 s
        hub.publish("mixer", await snapshot())
