"""python test_mod_claude.py — dos Edit seguidos al mismo archivo: el resultado del primero no cierra el permiso del segundo."""
import json
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path

import mod_claude as m


def line(t, **o):
    return json.dumps(dict(o, timestamp=datetime.fromtimestamp(t, timezone.utc).isoformat())) + "\n"


def edit(old):
    return {"file_path": "C:/demo/app.css", "old_string": old, "new_string": old + "!"}


t0 = time.time()
f = Path(tempfile.mkdtemp()) / "s.jsonl"
f.write_text(line(t0 - 5, type="assistant", message={"content": [
    {"type": "tool_use", "id": "c", "name": "Edit", "input": edit("dos")},  # uno igual, de antes
    {"type": "tool_use", "id": "a", "name": "Edit", "input": edit("uno")},
    {"type": "tool_use", "id": "b", "name": "Edit", "input": edit("dos")}]}), "utf-8")
s = m.Session(f)
s.feed()
# el permiso del segundo Edit llega (el hook puede traer claves de más, como replace_all)
p = {"t": t0, "body": {"tool_name": "Edit", "tool_input": dict(edit("dos"), replace_all=False)}}


def result(t, uid):
    with open(f, "a", encoding="utf-8") as w:
        w.write(line(t, type="user", message={"content": [{"type": "tool_result", "tool_use_id": uid}]}))
    s.feed()


result(t0 - 1, "c")  # uno idéntico de antes del permiso, leído tarde: no cuenta
assert not m.answered_at_pc(p, s), "un resultado viejo leído tarde cerró el permiso"
result(t0 + 1, "a")  # termina el primero, después de que llegó el permiso del segundo
assert not m.answered_at_pc(p, s), "el resultado del primer Edit cerró el permiso del segundo"
result(t0 + 2, "b")  # ahora sí: el segundo se respondió en la PC
assert m.answered_at_pc(p, s)

# uso: el semanal de Fable sale de limits[]; el de otro modelo y las ventanas sin dato no
u = m.parse_usage({"five_hour": {"utilization": 33.4, "resets_at": "a"}, "seven_day": {"utilization": 63, "resets_at": "b"},
                   "seven_day_opus": None, "extra_usage": {"is_enabled": False, "utilization": None}, "limits": [
                       {"kind": "weekly_all", "percent": 63, "resets_at": "b", "scope": None},
                       {"kind": "weekly_scoped", "percent": 12, "resets_at": "c", "scope": {"model": {"display_name": "Opus"}}},
                       {"kind": "weekly_scoped", "percent": 4.6, "resets_at": "c", "scope": {"model": {"display_name": "Fable"}}}]})
assert u == {"five_hour": {"pct": 33, "resets": "a"}, "seven_day": {"pct": 63, "resets": "b"}, "fable": {"pct": 5, "resets": "c"}}, u
assert m.parse_usage({"seven_day": {"utilization": 1}}) == {"seven_day": {"pct": 1, "resets": None}}
print("ok")
