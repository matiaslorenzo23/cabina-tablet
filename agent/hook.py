"""Hook de Claude Code -> agente Cabina. Solo usa la biblioteca estándar (arranca rápido).

  python hook.py permission   (PermissionRequest: espera la respuesta de la tablet)
  python hook.py stop         (Stop: entrega lo que mandaste desde la tablet o espera tu respuesta)

Si el agente no está o nadie responde, sale sin imprimir nada y Claude Code sigue como siempre.
"""
import json
import sys
import urllib.request

kind = sys.argv[1] if len(sys.argv) > 1 else ""
body = sys.stdin.buffer.read()
try:
    req = urllib.request.Request(f"http://127.0.0.1:47800/api/claude/{kind}", data=body,
                                 headers={"Content-Type": "application/json"})
    # el fin de turno puede esperar tu respuesta desde la tablet hasta 30 minutos
    res = json.load(urllib.request.urlopen(req, timeout=115 if kind == "permission" else 1830))
except Exception:
    sys.exit(0)

decision = res.get("decision")
if kind == "permission" and decision:
    # "allow"/"deny" (versiones viejas del agente) o el objeto completo: allow con regla o respuestas, deny con mensaje
    d = {"behavior": decision} if isinstance(decision, str) else decision
    if d.get("behavior") == "deny" and not d.get("message"):
        d["message"] = "Denegado desde la tablet (Cabina)."
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": d}}))
elif kind == "stop" and res.get("block"):
    print(json.dumps({"decision": "block", "reason": res["block"]}))
