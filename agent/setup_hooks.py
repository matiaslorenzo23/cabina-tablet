"""Agrega los hooks de Cabina a Claude Code (o los saca con --quitar).

  PermissionRequest -> los permisos y las preguntas de Claude llegan a la tablet
  Stop              -> lo que le dictás o escribís desde la tablet le llega a Claude al terminar el turno

Hace una copia de ~/.claude/settings.json antes de tocarlo.
"""
import json
import shutil
import sys
from pathlib import Path

settings = Path.home() / ".claude" / "settings.json"
hook = Path(__file__).with_name("hook.py").resolve().as_posix()
python = Path(sys.executable).resolve().as_posix()

data = json.loads(settings.read_text("utf-8")) if settings.exists() else {}
if settings.exists():
    shutil.copy(settings, settings.with_name("settings.json.bak-cabina"))
hooks = data.setdefault("hooks", {})
for event, kind, timeout in (("PermissionRequest", "permission", 120), ("Stop", "stop", 1850)):
    groups = [g for g in hooks.get(event, []) if "/agent/hook.py" not in json.dumps(g)]
    if "--quitar" not in sys.argv:
        groups.append({"hooks": [{"type": "command", "command": f'"{python}" "{hook}" {kind}', "timeout": timeout}]})
    if groups:
        hooks[event] = groups
    else:
        hooks.pop(event, None)
settings.parent.mkdir(parents=True, exist_ok=True)
settings.write_text(json.dumps(data, indent=2, ensure_ascii=False), "utf-8")
print("Hooks de Cabina", "quitados" if "--quitar" in sys.argv else "agregados", "en", settings)
