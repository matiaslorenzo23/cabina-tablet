"""iRacing: relativos, puestos, mapa grabado por pista, combustible y diferencias (rivales y mejor vuelta).

El mapa se arma con tu primera vuelta limpia (velocidad + rumbo, o latitud/longitud si iRacing
las da) y queda guardado por pista en %LOCALAPPDATA%\\cabina\\tracks.
"""
import asyncio
import json
import math
import os
import time
from pathlib import Path

import irsdk

TRACKS = Path(os.environ.get("LOCALAPPDATA", ".")) / "cabina" / "tracks"
N = 300  # puntos del mapa

ir = irsdk.IRSDK()
hub = None


def racing():
    """True con el simulador abierto (no la UI de iRacing)."""
    return bool(ir.is_initialized and ir.is_connected)


def v(name, default=None):
    try:
        x = ir[name]
    except (KeyError, AttributeError, TypeError):
        return default
    return default if x is None else x


class Race:
    def __init__(self):
        self.track_id = self.track_name = self.pts = None
        self.rec, self.x, self.y, self.t, self.last_pct = {}, 0.0, 0.0, None, None
        self.last_lap = self.fuel_at_lap = None
        self.pitted, self.fuel_hist = False, []
        self.t_cars = self.t_rel = self.t_slow = 0.0
        self.slow = {}

    # ---------- mapa ----------
    def load_track(self, tid, name):
        self.track_id, self.track_name, self.rec, self.last_pct = tid, name, {}, None
        f = TRACKS / f"{tid}.json"
        self.pts = json.loads(f.read_text("utf-8"))["pts"] if f.exists() else None
        self.pub_track()

    def pub_track(self):
        hub.publish("race.track", {"name": self.track_name, "pts": self.pts,
                                   "rec": round(len(self.rec) / N * 100)})

    def record(self, pct, now):
        if self.last_pct is not None and self.last_pct > 0.9 and pct < 0.1:  # cruzó la línea
            self.finish_lap()
            self.rec, self.x, self.y = {}, 0.0, 0.0
        lat, lon = v("Lat", 0), v("Lon", 0)
        if lat and lon:
            pos = (lon * math.cos(math.radians(lat)), lat)
        else:
            dt = now - self.t if self.t else 0.0
            speed, yaw = v("Speed", 0.0), v("Yaw", 0.0)
            self.x += speed * math.cos(yaw) * dt
            self.y += speed * math.sin(yaw) * dt
            pos = (self.x, self.y)
        self.t, self.last_pct = now, pct
        self.rec[int(pct * N) % N] = pos

    def finish_lap(self):
        if len(self.rec) < N * 0.9 or self.track_id is None:
            return  # vuelta incompleta (boxes, salida de pista): se descarta
        pts = [self.rec.get(i) for i in range(N)]
        known = [i for i, p in enumerate(pts) if p]
        for j, k in enumerate(known):  # rellena huecos interpolando
            nxt = known[(j + 1) % len(known)]
            gap = (nxt - k) % N
            for s in range(1, gap):
                a, b, t = pts[k], pts[nxt], s / gap
                pts[(k + s) % N] = (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)
        ex, ey = pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1]  # cierra la deriva
        pts = [(x - ex * i / (N - 1), y - ey * i / (N - 1)) for i, (x, y) in enumerate(pts)]
        xs, ys = [p[0] for p in pts], [p[1] for p in pts]
        span = max(max(xs) - min(xs), max(ys) - min(ys)) or 1
        self.pts = [[round((x - min(xs)) / span, 4), round((y - min(ys)) / span, 4)] for x, y in pts]
        TRACKS.mkdir(parents=True, exist_ok=True)
        (TRACKS / f"{self.track_id}.json").write_text(json.dumps({"name": self.track_name, "pts": self.pts}), "utf-8")
        self.pub_track()

    # ---------- combustible ----------
    def fuel_step(self):
        lc, fuel = v("LapCompleted"), v("FuelLevel")
        if lc is None or fuel is None:
            return
        if self.last_lap is None or lc < self.last_lap:
            self.last_lap, self.fuel_at_lap, self.pitted = lc, fuel, False
            return
        if v("OnPitRoad", False):
            self.pitted = True
        if lc > self.last_lap:
            used = self.fuel_at_lap - fuel
            if not self.pitted and 0 < used < 50:
                self.fuel_hist = (self.fuel_hist + [used])[-5:]
            self.last_lap, self.fuel_at_lap, self.pitted = lc, fuel, False

    # ---------- vuelta del loop ----------
    def tick(self, now):
        wi, di = v("WeekendInfo"), v("DriverInfo")
        if not wi or not di:
            return
        if wi.get("TrackID") != self.track_id:
            self.load_track(wi.get("TrackID"), wi.get("TrackDisplayName"))
        me = v("PlayerCarIdx", 0)
        pcts = v("CarIdxLapDistPct", [])
        mine = pcts[me] if me < len(pcts) else -1
        if v("IsOnTrack", False) and not v("OnPitRoad", False) and self.pts is None and mine >= 0:
            self.record(mine, now)
            if int(now) % 5 == 0:
                self.pub_track()
        else:
            self.t = None
        self.fuel_step()

        drivers = {d["CarIdx"]: d for d in di.get("Drivers", [])
                   if not d.get("CarIsPaceCar") and not d.get("IsSpectator")}
        pit = v("CarIdxOnPitRoad", [])
        if now - self.t_cars >= 0.2:
            self.t_cars = now
            hub.publish("race.cars", [[round(p, 4), int(i == me), int(bool(pit[i]))]
                                      for i, p in enumerate(pcts) if p >= 0 and i in drivers])
        if now - self.t_slow >= 1:
            self.t_slow = now
            self.slow = self.slow_data(me, drivers, di)
        if now - self.t_rel >= 0.25 and mine >= 0:
            self.t_rel = now
            hub.publish("race", dict(self.slow, rel=self.relatives(me, mine, pcts, drivers, di),
                                     live=self.live(me, mine, pcts, drivers, di)))

    def session_type(self):
        try:
            return v("SessionInfo")["Sessions"][v("SessionNum", 0)]["SessionType"]
        except (TypeError, KeyError, IndexError):
            return ""

    def est_lap(self, di):
        return di.get("DriverCarEstLapTime") or v("LapBestLapTime", 0) or 90.0

    def relatives(self, me, mine, pcts, drivers, di):
        laps, pos, pit = v("CarIdxLap", []), v("CarIdxPosition", []), v("CarIdxOnPitRoad", [])
        est, race = self.est_lap(di), self.session_type() == "Race"
        rows = []
        for i, p in enumerate(pcts):
            d = drivers.get(i)
            if p < 0 or not d:
                continue
            rel = 0.0 if i == me else (p - mine + 0.5) % 1 - 0.5
            lapdiff = (laps[i] + p) - (laps[me] + mine) if race else 0
            rows.append((rel, {
                "pos": pos[i], "num": d.get("CarNumber"), "name": d.get("UserName"),
                "ir": d.get("IRating"), "lic": d.get("LicString"), "gap": round(abs(rel) * est, 1),
                "lap": 1 if lapdiff > 0.5 else -1 if lapdiff < -0.5 else 0,
                "pit": bool(pit[i]), "me": i == me}))
        ahead = sorted((r for r in rows if r[0] > 0), key=lambda r: r[0])[:3][::-1]
        behind = sorted((r for r in rows if r[0] < 0), key=lambda r: -r[0])[:3]
        mine_row = [r for r in rows if r[1]["me"]]
        return [r[1] for r in ahead + mine_row + behind]

    def live(self, me, mine, pcts, drivers, di):
        """Lo que cambia dentro de la vuelta: delta con tu mejor vuelta de la sesión y, en carrera,
        el rival de adelante y el de atrás por puesto (no el vecino en pista, que puede ser un rezagado)."""
        ok = v("LapDeltaToSessionBestLap_OK", False)
        out = {"delta": round(v("LapDeltaToSessionBestLap", 0.0), 2) if ok else None, "ahead": None, "behind": None}
        pos, laps = v("CarIdxPosition", []), v("CarIdxLap", [])
        if self.session_type() != "Race" or me >= len(pos) or me >= len(laps) or pos[me] <= 0:
            return out
        by_pos = {pos[i]: i for i in drivers if i < len(pos) and i < len(laps) and i < len(pcts) and pos[i] > 0}
        est = self.est_lap(di)
        for key, step in (("ahead", -1), ("behind", 1)):
            i = by_pos.get(pos[me] + step)
            if i is None or pcts[i] < 0:
                continue
            # ponytail: distancia en pista × vuelta estimada, igual que Relativos: el número sube en las rectas
            # y baja en las curvas lentas. Si molesta, pasar los dos a CarIdxEstTime.
            dist = abs((laps[i] + pcts[i]) - (laps[me] + mine))
            out[key] = {"pos": pos[i], "name": drivers[i].get("UserName"),
                        "gap": round(dist % 1 * est, 1), "laps": int(dist)}
        return out

    def slow_data(self, me, drivers, di):
        pos, pit = v("CarIdxPosition", []), v("CarIdxOnPitRoad", [])
        last, best, f2 = v("CarIdxLastLapTime", []), v("CarIdxBestLapTime", []), v("CarIdxF2Time", [])
        order = sorted((pos[i], i) for i in drivers if i < len(pos) and pos[i] > 0)
        k = next((n for n, (_, i) in enumerate(order) if i == me), 0)
        start = max(0, min(k - 6, len(order) - 13))
        # fuera de carrera CarIdxF2Time es el tiempo de vuelta, no una diferencia: la saco contra la mejor vuelta
        race = self.session_type() == "Race"
        fast = min(((best[i], i) for i in drivers if i < len(best) and best[i] > 0), default=None)

        def diff(i):
            if race:
                return round(f2[i], 1)
            return round(best[i] - fast[0], 3) if fast and best[i] > 0 else 0

        std = [{"pos": p, "num": drivers[i].get("CarNumber"), "name": drivers[i].get("UserName"),
                "last": round(last[i], 3), "best": round(best[i], 3), "gap": diff(i),
                "pit": bool(pit[i]), "me": i == me} for p, i in order[start:start + 13]]

        fuel, avg = v("FuelLevel", 0.0), (sum(self.fuel_hist) / len(self.fuel_hist) if self.fuel_hist else None)
        est = self.est_lap(di)
        laps_rem, time_rem = v("SessionLapsRemainEx", 0), v("SessionTimeRemain", 0)
        to_go = laps_rem if 0 < laps_rem < 32000 else (time_rem / est if time_rem and time_rem > 0 else None)
        try:
            total_laps = v("SessionInfo")["Sessions"][v("SessionNum", 0)]["SessionLaps"]
        except (TypeError, KeyError, IndexError):
            total_laps = ""
        return {
            "hdr": {"track": self.track_name, "type": self.session_type(), "lap": v("Lap", 0),
                    "laps": total_laps if str(total_laps).isdigit() else None,
                    "timeRem": round(time_rem) if 0 < time_rem < 1e6 else None,
                    "pos": v("PlayerCarPosition", 0), "last": round(v("LapLastLapTime", 0), 3),
                    "best": round(v("LapBestLapTime", 0), 3)},
            "std": std,
            # la mejor vuelta de la sesión, de quien sea
            "p1": {"best": round(fast[0], 3), "name": drivers[fast[1]].get("UserName"), "me": fast[1] == me} if fast else None,
            "fuel": {"fuel": round(fuel, 1), "avg": round(avg, 2) if avg else None,
                     "lapsLeft": round(fuel / avg, 1) if avg else None,
                     "toGo": round(to_go, 1) if to_go is not None else None,
                     "need": round(max(0.0, (to_go + 1) * avg - fuel), 1) if avg and to_go is not None else None},
        }


async def run(h):
    global hub
    hub = h
    race = Race()
    while True:
        if not (ir.is_initialized and ir.is_connected):
            if ir.is_initialized:
                ir.shutdown()
                race = Race()
            hub.publish("race.state", {"on": False})
            if not ir.startup():
                await asyncio.sleep(3)
                continue
        hub.publish("race.state", {"on": True})
        ir.freeze_var_buffer_latest()
        try:
            race.tick(time.monotonic())
        except (KeyError, IndexError, TypeError, ValueError, ZeroDivisionError) as e:
            print("iracing:", repr(e), flush=True)
        ir.unfreeze_var_buffer_latest()
        await asyncio.sleep(0.1)
