"""python test_mod_iracing.py — el rival es por puesto (no el vecino en pista), vueltas de diferencia,
y en clasificación la diferencia sale contra la mejor vuelta. Con un iRacing falso: no hace falta abrir el simulador."""
import mod_iracing as m


class Hub:
    def __init__(self):
        self.out = {}

    def publish(self, topic, data):
        self.out[topic] = data


def tick(session, me, cars, **extra):
    """cars: {idx: (puesto, vuelta, pct de la vuelta, mejor tiempo)}. Devuelve lo que sale por "race"."""
    n = max(cars) + 1

    def col(k, empty):
        return [cars[i][k] if i in cars else empty for i in range(n)]

    m.hub = Hub()
    m.ir = dict({
        "WeekendInfo": {"TrackID": -1, "TrackDisplayName": "Pista de prueba"},
        "DriverInfo": {"DriverCarEstLapTime": 100.0,
                       "Drivers": [{"CarIdx": i, "UserName": f"Piloto {i}", "CarNumber": str(i)} for i in cars]},
        "SessionInfo": {"Sessions": [{"SessionType": session, "SessionLaps": "unlimited"}]},
        "SessionNum": 0, "PlayerCarIdx": me,
        "CarIdxPosition": col(0, 0), "CarIdxLap": col(1, -1), "CarIdxLapDistPct": col(2, -1.0),
        "CarIdxBestLapTime": col(3, 0.0), "CarIdxLastLapTime": col(3, 0.0), "CarIdxF2Time": col(3, 0.0),
        "CarIdxOnPitRoad": [False] * n,
    }, **extra)
    m.Race().tick(1000.0)
    return m.hub.out.get("race")


# Carrera, voy 3º. El auto pegado adelante en pista (idx 9) es un rezagado: mi rival es el 2º.
r = tick("Race", 2, {0: (1, 5, .50, 90), 1: (2, 5, .32, 91), 2: (3, 5, .30, 92), 3: (4, 5, .25, 93), 9: (8, 4, .31, 99)})
assert r["live"]["ahead"] == {"pos": 2, "name": "Piloto 1", "gap": 2.0, "laps": 0}, r["live"]
assert r["live"]["behind"] == {"pos": 4, "name": "Piloto 3", "gap": 5.0, "laps": 0}, r["live"]
assert r["std"][0]["gap"] == 90, r["std"][0]  # en carrera sigue siendo el F2 de iRacing

# Primero y último: falta un rival, no se inventa
r = tick("Race", 0, {0: (1, 5, .5, 90), 1: (2, 5, .4, 91)})
assert r["live"]["ahead"] is None and r["live"]["behind"]["pos"] == 2, r["live"]
r = tick("Race", 1, {0: (1, 5, .5, 90), 1: (2, 5, .4, 91)})
assert r["live"]["behind"] is None and r["live"]["ahead"]["pos"] == 1, r["live"]

# El de adelante me sacó dos vueltas
r = tick("Race", 1, {0: (1, 7, .45, 90), 1: (2, 5, .40, 91)})
assert r["live"]["ahead"]["laps"] == 2 and r["live"]["ahead"]["gap"] == 5.0, r["live"]

# Clasificación: diferencia contra la mejor vuelta, sin rivales, y el que no marcó tiempo no figura
r = tick("Open Qualify", 1, {0: (1, 2, .1, 90.0), 1: (2, 2, .6, 90.345), 2: (0, 1, .3, 0.0)},
         LapDeltaToSessionBestLap=-0.123, LapDeltaToSessionBestLap_OK=True)
assert [x["gap"] for x in r["std"]] == [0, 0.345], r["std"]
assert r["p1"] == {"best": 90.0, "name": "Piloto 0", "me": False}, r["p1"]
assert r["live"] == {"delta": -0.12, "ahead": None, "behind": None}, r["live"]

# Nadie marcó tiempo todavía
r = tick("Practice", 0, {0: (0, 1, .2, 0.0)})
assert r["p1"] is None and r["std"] == [] and r["live"]["delta"] is None, r

# iRacing recién abierto, casi sin variables: no revienta
m.hub, m.ir = Hub(), {"WeekendInfo": {"TrackID": -1}, "DriverInfo": {"Drivers": [{"CarIdx": 0}]}}
m.Race().tick(1000.0)

print("ok")
