"""PC: CPU, RAM, red y GPU NVIDIA, una vez por segundo."""
import asyncio
import time

import psutil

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


async def run(hub):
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
