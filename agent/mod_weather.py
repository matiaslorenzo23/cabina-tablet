"""Clima (Open-Meteo, sin clave). Cada 10 minutos.

Dos formas en config.json (sin esa sección, el clima no se muestra):
  "weather": {"lat": -34.60, "lon": -58.38}                         pronóstico de Open-Meteo para ese lugar
  "weather": {"url": "https://tu-estacion/api", "fields": {...}}    tu propia fuente (una estación, otra API)
     "fields" dice dónde está cada dato en el JSON, con puntos: "actual.temp", "dias.0.tmax".
     Claves: temp, text, icon (código WMO o palabra: despejado/parcial/nublado/lluvia/tormenta/nieve/niebla),
             max, min, rain (% de lluvia), sunrise y sunset ("HH:MM", para la luna de noche).

Opcional, "week" dentro de "weather": al tocar el clima se abre una ventana con hoy y los 7 días que siguen.
  "week": {"name": "Casa", "lat": -34.60, "lon": -58.38}                          de Open-Meteo
  "week": {"name": "Casa", "url": "...", "days": "pronostico.dias", "fields": {...}}  tu fuente: "days" es la
     lista de días y "fields" dice dónde está cada dato dentro de un día: date, text, icon, max, min, rain, mm.
"""
import asyncio
import time

import aiohttp

URL = "https://api.open-meteo.com/v1/forecast"
CODES = [  # código WMO -> texto
    ((0,), "Despejado"), ((1,), "Casi despejado"), ((2,), "Parcialmente nublado"), ((3,), "Nublado"),
    ((45, 48), "Niebla"), ((51, 53, 55, 56, 57), "Llovizna"), ((61, 63, 65, 66, 67), "Lluvia"),
    ((71, 73, 75, 77), "Nieve"), ((80, 81, 82), "Chaparrones"), ((85, 86), "Nevadas"), ((95, 96, 99), "Tormenta"),
]


def describe(code):
    return next((t for codes, t in CODES if code in codes), "")


def pick(d, path):
    """"pronostico.dias.0.tmax" -> d["pronostico"]["dias"][0]["tmax"]; None si no está."""
    for k in str(path).split("."):
        try:
            d = d[int(k)] if isinstance(d, list) else d[k]
        except (KeyError, IndexError, ValueError, TypeError):
            return None
    return d


def _num(x):
    return round(x) if isinstance(x, (int, float)) else None


async def from_url(http, place):
    async with http.get(place["url"]) as r:
        d = await r.json(content_type=None)
    f = place.get("fields") or {}
    get = lambda k: pick(d, f[k]) if k in f else None  # noqa: E731
    icon = get("icon")
    day = True
    if get("sunrise") and get("sunset"):
        now = time.strftime("%H:%M")
        day = get("sunrise") <= now < get("sunset")
    return {"temp": _num(get("temp")), "text": get("text") or (describe(icon) if isinstance(icon, int) else ""),
            "code": icon if isinstance(icon, int) else None, "icon": icon if isinstance(icon, str) else None,
            "day": day, "max": _num(get("max")), "min": _num(get("min")), "rain": _num(get("rain"))}


def _day(x):
    icon = x.get("icon")
    return {"date": x.get("date"), "text": x.get("text") or (describe(icon) if isinstance(icon, int) else ""),
            "code": icon if isinstance(icon, int) else None, "icon": icon if isinstance(icon, str) else None,
            "max": _num(x.get("max")), "min": _num(x.get("min")), "rain": _num(x.get("rain")), "mm": _num(x.get("mm"))}


async def week(http, place):
    """Hoy y los 7 días que siguen, para la ventana que se abre al tocar el clima."""
    if place.get("url"):
        async with http.get(place["url"]) as r:
            d = await r.json(content_type=None)
        f = place.get("fields") or {}
        rows = [{k: pick(x, p) for k, p in f.items()} for x in pick(d, place.get("days", "")) or []]
    else:
        params = {"latitude": place["lat"], "longitude": place["lon"], "timezone": "auto", "forecast_days": 8,
                  "daily": "weather_code,temperature_2m_max,temperature_2m_min,"
                           "precipitation_probability_max,precipitation_sum"}
        async with http.get(URL, params=params) as r:
            d = (await r.json())["daily"]
        rows = [dict(zip(("date", "icon", "max", "min", "rain", "mm"), v)) for v in zip(
            d["time"], d["weather_code"], d["temperature_2m_max"], d["temperature_2m_min"],
            d["precipitation_probability_max"], d["precipitation_sum"])]
    return {"name": place.get("name", ""), "days": [_day(x) for x in rows[:8]]}


async def run(hub, cfg):
    last_week = None
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=15)) as http:
        while True:
            place = cfg.get("weather")
            if place and place.get("week"):
                try:
                    last_week = await week(http, place["week"])
                except (aiohttp.ClientError, asyncio.TimeoutError, ValueError, KeyError, TypeError) as e:
                    print("clima de la semana:", repr(e), flush=True)
            if place and place.get("url"):
                try:
                    hub.publish("weather", dict(await from_url(http, place), week=last_week))
                except (aiohttp.ClientError, asyncio.TimeoutError, ValueError) as e:
                    print("clima:", repr(e), flush=True)
            elif place and "lat" in place and "lon" in place:
                params = {
                    "latitude": place["lat"], "longitude": place["lon"], "timezone": "auto", "forecast_days": 1,
                    "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,is_day",
                    "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
                }
                try:
                    async with http.get(URL, params=params) as r:
                        d = await r.json()
                    c, day = d["current"], d["daily"]
                    hub.publish("weather", {
                        "place": place.get("name", ""),
                        "temp": round(c["temperature_2m"]), "feels": round(c["apparent_temperature"]),
                        "text": describe(c["weather_code"]), "wind": round(c["wind_speed_10m"]),
                        "code": c["weather_code"], "day": bool(c.get("is_day", 1)),
                        "max": round(day["temperature_2m_max"][0]), "min": round(day["temperature_2m_min"][0]),
                        "rain": day["precipitation_probability_max"][0], "week": last_week,
                    })
                except (aiohttp.ClientError, asyncio.TimeoutError, KeyError, IndexError, TypeError):
                    pass  # sin red: queda el último dato
            await asyncio.sleep(600)
