"""La tablet solo puede pedir teclas que estén en la config: python agent\\test_mod_teclas.py"""
import mod_teclas as t

t.cfg = {"teclas": {"proyectos": [{"name": "A", "dir": "C:\\a"}], "apps": [{"name": "B", "open": "b.exe"}]}}
assert t.pick("proyectos", 0)["dir"] == "C:\\a"
assert t.pick("apps", 0)["open"] == "b.exe"
for g, i in [("apps", 1), ("apps", -1), ("apps", "0"), ("apps", True), ("apps", None), ("tokens", 0), (None, 0)]:
    assert t.pick(g, i) is None, (g, i)
t.cfg = {}
assert t.pick("apps", 0) is None


def sin_mic():
    raise t.COMError(-2147023728, "Elemento no encontrado", None)


t.AudioUtilities.GetMicrophone = sin_mic  # PC sin micrófono: la tecla dice "No hay", el agente sigue
assert t.state()["mic"] is None

# Con el simulador abierto, nada que abra ventanas: un toque sin querer te saca de la carrera
import asyncio  # noqa: E402

llamadas = []


class Anota:
    def __getattr__(self, n):
        return lambda *a, **k: llamadas.append(n)

    def publish(self, *a):
        pass


t.hub = t.user32 = Anota()
t.subprocess.Popen = lambda *a, **k: llamadas.append("Popen")
t.os.startfile = lambda *a: llamadas.append("startfile")
t.cfg = {"teclas": {"proyectos": [{"name": "A", "dir": "C:\\a"}], "apps": [{"name": "B", "open": "b.exe"}]}}
t.mod_iracing.racing = lambda: True
for a, g in [("abrir", "proyectos"), ("abrir", "apps"), ("shot", None), ("lock", None)]:
    asyncio.run(t.command(a, {"g": g, "i": 0}))
assert llamadas == [], llamadas
assert t.state()["racing"] is True
t.mod_iracing.racing = lambda: False
asyncio.run(t.command("abrir", {"g": "apps", "i": 0}))
assert llamadas == ["startfile"], llamadas
print("ok")
