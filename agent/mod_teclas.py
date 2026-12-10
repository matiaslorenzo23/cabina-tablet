"""Teclas: abren tus proyectos (Claude Code en su carpeta) y tus apps, y controlan la PC.

Qué abre cada tecla está en config.json ("teclas"), en esta PC. La tablet manda solo el grupo y el
número de tecla, nunca una ruta ni un comando.
"""
import asyncio
import ctypes
import os
import subprocess
import sys

sys.coinit_flags = 0  # COM en modo MTA, como el mezclador
from comtypes import CLSCTX_ALL, COMError  # noqa: E402
from pycaw.pycaw import AudioUtilities, IAudioEndpointVolume  # noqa: E402

import mod_iracing  # noqa: E402

user32 = ctypes.windll.user32
WINDOWS = ("abrir", "shot", "lock")  # tapan la pantalla: con el simulador abierto no hacen nada
AWAKE = 0x80000000 | 0x1 | 0x2  # ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED
hub = cfg = None
awake = False


def mic():
    try:
        d = AudioUtilities.GetMicrophone()
        # QueryInterface y no cast(): con cast, Windows libera el objeto dos veces y el agente se cae
        return d.Activate(IAudioEndpointVolume._iid_, CLSCTX_ALL, None).QueryInterface(IAudioEndpointVolume) if d else None
    except (OSError, COMError):  # sin micrófono
        return None


def state():
    t, m = cfg.get("teclas", {}), mic()
    return {"proyectos": [p["name"] for p in t.get("proyectos", [])], "apps": [a["name"] for a in t.get("apps", [])],
            "mic": None if m is None else bool(m.GetMute()), "awake": awake, "racing": mod_iracing.racing()}


def pick(group, i):
    """La tecla pedida, solo si existe en la config."""
    items = cfg.get("teclas", {}).get(group) if group in ("proyectos", "apps") else None
    if items and type(i) is int and 0 <= i < len(items):
        return items[i]


async def command(action, args):
    global awake
    if action in WINDOWS and mod_iracing.racing():
        pass
    elif action == "abrir":
        it = pick(args.get("g"), args.get("i"))
        if not it:
            return
        try:
            if args["g"] == "proyectos":
                subprocess.Popen(["wt", "-d", it["dir"], "claude"])
            else:
                os.startfile(it["open"])  # exe, "shell:AppsFolder\<AppID>" o un link como steam://
        except OSError as e:
            print("teclas:", it.get("name"), repr(e), flush=True)
    elif action == "mic" and (m := mic()):
        m.SetMute(int(not m.GetMute()), None)
    elif action == "lock":
        user32.LockWorkStation()
    elif action == "shot":  # Win+ImprPant: Windows la guarda en Imágenes\Screenshots
        for vk, up in ((0x5B, 0), (0x2C, 0), (0x2C, 2), (0x5B, 2)):
            user32.keybd_event(vk, 0, up, 0)
    elif action == "awake":
        awake = not awake
        ctypes.windll.kernel32.SetThreadExecutionState(AWAKE if awake else 0x80000000)
    hub.publish("teclas", state())


async def run(h, c):
    global hub, cfg
    hub, cfg = h, c
    while True:  # el micrófono se puede silenciar también desde la PC
        try:
            hub.publish("teclas", state())
        except Exception as e:  # una config rota no tira abajo todo el agente
            print("teclas:", repr(e), flush=True)
        await asyncio.sleep(2)
