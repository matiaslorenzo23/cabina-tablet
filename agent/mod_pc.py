"""PC: CPU, RAM, red y GPU NVIDIA, una vez por segundo. Y el test de velocidad de internet, al tocar Red."""
import asyncio
import re
import time

import aiohttp
import psutil

import mod_iracing

CF = "https://speed.cloudflare.com/__down?bytes="  # sin clave
hub = None
testing = False

try:
    import pynvml
    pynvml.nvmlInit()
    GPU = pynvml.nvmlDeviceGetHandleByIndex(0)
except Exception:  # sin NVIDIA o sin driver: la GPU no se muestra
    GPU = None


def gpu_stats():
    if not GPU:
        return None
    try:
        u = pynvml.nvmlDeviceGetUtilizationRates(GPU)
        mem = pynvml.nvmlDeviceGetMemoryInfo(GPU)
        return {
            "load": u.gpu,
            "temp": pynvml.nvmlDeviceGetTemperature(GPU, pynvml.NVML_TEMPERATURE_GPU),
            "mem": round(mem.used / mem.total * 100),
            "watts": round(pynvml.nvmlDeviceGetPowerUsage(GPU) / 1000),
        }
    except pynvml.NVMLError:  # GPU dormida (laptop con Optimus)
        return {"load": 0, "temp": None, "mem": 0, "watts": 0}


async def command(action, args):
    """Ping (el mejor de 3) y bajada durante 8 s como mucho."""
    global testing
    if action != "speedtest" or testing:
        return
    if mod_iracing.racing():  # no comerle la conexión a la carrera
        hub.publish("net.test", {"error": "Con iRacing abierto, no", "at": time.time()})
        return
    testing = True
    hub.publish("net.test", {"run": True, "at": time.time()})
    try:
        async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=20)) as s:
            pings = []
            for _ in range(3):
                t = time.monotonic()
                async with s.get(CF + "0", raise_for_status=True) as r:
                    await r.read()
                # el RTT de TCP que mide Cloudflare, sin lo que tarda su servidor; si no viene, el tiempo medido
                rtt = re.search(r"min_rtt=(\d+)", ",".join(r.headers.getall("Server-Timing", [])))
                pings.append(int(rtt[1]) / 1e6 if rtt else time.monotonic() - t)
            n, t = 0, time.monotonic()
            async with s.get(CF + "50000000", raise_for_status=True) as r:  # más de ~50 MB da 403
                async for chunk in r.content.iter_chunked(1 << 16):
                    n += len(chunk)
                    if time.monotonic() - t > 8:
                        break
            mbps = n * 8 / (time.monotonic() - t) / 1e6
        hub.publish("net.test", {"down": round(mbps), "ping": round(min(pings) * 1000), "at": time.time()})
    except (aiohttp.ClientError, asyncio.TimeoutError) as e:
        print("speedtest:", repr(e), flush=True)
        hub.publish("net.test", {"error": "No se pudo medir", "at": time.time()})
    finally:
        testing = False


async def run(h):
    global hub
    hub = h
    psutil.cpu_percent()
    last = psutil.net_io_counters()
    t0 = time.monotonic()
    while True:
        await asyncio.sleep(1)
        now = psutil.net_io_counters()
        t1 = time.monotonic()
        dt = t1 - t0
        vm = psutil.virtual_memory()
        hub.publish("pc", {
            "cpu": round(psutil.cpu_percent()),
            "ram": round(vm.percent),
            "ramGb": round(vm.used / 2**30, 1),
            "ramTotal": round(vm.total / 2**30),
            "down": round((now.bytes_recv - last.bytes_recv) / dt),
            "up": round((now.bytes_sent - last.bytes_sent) / dt),
            "gpu": gpu_stats(),
        })
        last, t0 = now, t1
