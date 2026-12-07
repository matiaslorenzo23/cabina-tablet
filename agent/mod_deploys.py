"""Deploys: última ejecución de GitHub Actions de tus repos activos, salud de tus servidores y, opcional,
el estado de un VPS con Docker (apps, usuarios activos, CPU y RAM) por SSH, solo lectura.

Avisa en la tablet cuando una ejecución termina (bien o mal) y cuando un servidor o una app se cae o vuelve.
Todo se configura en config.json (ver README y config.example.json):
  "github":  {"days": 60}                      repos con push en los últimos N días (usa la sesión de `gh`)
             "runner": "C:/actions-runner"        opcional: la cola de tu runner propio (self-hosted) en esta PC
  "servers": [{"name": "Mi web", "url": "https://..."}]
  "vps":     {"ssh": "usuario@host", "key": "~/.ssh/id_ed25519", "apps_dir": "/srv/apps", ...}
             "deploy_script": "deploy.sh"         opcional: mientras corre `deploy.sh <app>` en el VPS, esa app sale "Deployando"
"""
import asyncio
import json
import os
import re
import shlex
import subprocess
import time
from datetime import datetime

import aiohttp

import mod_claude

API = "https://api.github.com"
NO_WINDOW = 0x08000000
UNITS = {"second": "s", "minute": "min", "hour": "h", "day": "días", "week": "semanas", "month": "meses", "year": "años"}


def iso(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() if s else 0


def gh_token():
    try:
        r = subprocess.run(["gh", "auth", "token"], capture_output=True, text=True, creationflags=NO_WINDOW)
        return r.stdout.strip()
    except OSError:  # sin GitHub CLI: la sección de GitHub queda vacía
        return ""


async def poll_github(http, state, days):
    now = time.time()
    if now - state["repos_t"] > 600:
        async with http.get(f"{API}/user/repos", params={"per_page": "100", "sort": "pushed", "affiliation": "owner,organization_member"}) as r:
            if r.status == 200:
                state["repos"] = [x["full_name"] for x in await r.json() if now - iso(x["pushed_at"]) < days * 86400][:15]
                state["repos_t"] = now
    for full in state["repos"]:
        etag = state["etags"].get(full)
        # con ETag, las respuestas 304 no gastan el límite de la API
        async with http.get(f"{API}/repos/{full}/actions/runs", params={"per_page": "1"},
                            headers={"If-None-Match": etag} if etag else {}) as r:
            if r.status != 200:
                continue
            state["etags"][full] = r.headers.get("ETag", "")
            wr = (await r.json()).get("workflow_runs") or []
        if not wr:
            continue
        w = wr[0]
        new = {"repo": full.split("/")[1], "workflow": w["name"], "branch": w["head_branch"], "id": w["id"],
               "status": w["status"], "conclusion": w["conclusion"], "ts": round(iso(w["updated_at"]))}
        old = state["runs"].get(full)
        if old and new["status"] == "completed" and (old["id"] != new["id"] or old["status"] != "completed"):
            ok = new["conclusion"] == "success"
            mod_claude.toast(("Deploy OK · " if ok else "Falló · ") + new["repo"] + " · " + new["workflow"])
        state["runs"][full] = new


WAITING = ("queued", "pending", "waiting", "requested")


async def poll_runner(http, folder):
    """La cola de un runner propio en esta PC: lo que espera o corre en su repo y si el runner está conectado.
    El repo y el nombre salen del archivo .runner que deja `config.cmd` al registrarlo."""
    try:
        with open(os.path.join(os.path.expanduser(folder), ".runner"), encoding="utf-8-sig") as f:
            reg = json.load(f)
    except (OSError, ValueError):
        return None
    full = "/".join(reg["gitHubUrl"].rstrip("/").split("/")[-2:])
    runs, seen = [], set()
    # ponytail: corre todo lo que no terminó en ese repo; si otro runner comparte el repo, filtrar por etiquetas del job.
    # La lista sin filtro trae lo último al instante (el filtro por estado tarda en indexar); los filtros, lo viejo trabado.
    for status in ("", "in_progress") + WAITING[:2]:
        async with http.get(f"{API}/repos/{full}/actions/runs", params={"status": status, "per_page": "30"} if status else {"per_page": "30"}) as r:
            if r.status != 200:
                continue
            for w in (await r.json()).get("workflow_runs") or []:
                if w["status"] != "completed" and w["id"] not in seen:
                    seen.add(w["id"])
                    runs.append(w)
    state = None
    async with http.get(f"{API}/repos/{full}/actions/runners") as r:  # pide ser admin del repo; si no, queda sin estado
        if r.status == 200:
            me = next((x for x in (await r.json()).get("runners") or [] if x["name"] == reg.get("agentName")), None)
            if me:
                state = "busy" if me["busy"] else me["status"]  # busy | online | offline
    runs.sort(key=lambda w: (w["status"] != "in_progress", w["created_at"]))
    return {"repo": full.split("/")[1], "state": state,
            "queue": [{"title": w.get("display_title") or w["name"], "workflow": w["name"], "branch": w["head_branch"],
                       "status": w["status"], "ts": round(iso(w["created_at"]))} for w in runs]}


async def poll_servers(http, servers, health):
    for s in servers:
        t0 = time.monotonic()
        try:
            async with http.get(s["url"]) as r:
                up = r.status < 500
        except (aiohttp.ClientError, asyncio.TimeoutError):
            up = False
        old = health.get(s["url"])
        if old and old["up"] != up:
            mod_claude.toast(("Volvió · " if up else "Servidor caído · ") + s["name"])
        health[s["url"]] = {"name": s["name"], "host": s["url"].split("//")[-1].split("/")[0], "up": up,
                            "ms": round((time.monotonic() - t0) * 1000) if up else None, "ts": round(time.time())}


# ---------- VPS con Docker (opcional) ----------
def vps_command(v):
    """Un solo viaje por SSH, solo lectura. Secciones separadas por "##":
    contenedores | app y su dominio (de su Caddyfile) | conexiones, SSH, carga, CPUs, RAM | medidores de usuarios."""
    q = shlex.quote
    apps_dir = v.get("apps_dir", "/srv/apps").rstrip("/")
    proxy = v.get("proxy_container", "")
    conns = "ss -Htn state established '( sport = :443 or sport = :80 )' | awk '{print $4}' | sed -E 's/:[0-9]+$//' | sort -u | wc -l"
    lines = [
        "docker ps -a --format '{{.Names}}|{{.State}}|{{.Status}}'; echo '##'",
        f"for d in {q(apps_dir)}/*/; do n=$(basename \"$d\"); "
        "h=$(grep -v '^\\s*#' \"$d/Caddyfile\" 2>/dev/null | grep -m1 -oE '^[a-z0-9.-]+\\.[a-z]{2,}'); echo \"$n|$h\"; done; echo '##'",
        # si el proxy corre en Docker, las conexiones se cuentan dentro de su red
        (f"P=$(docker inspect -f '{{{{.State.Pid}}}}' {q(proxy)} 2>/dev/null); "
         f"if [ -n \"$P\" ]; then nsenter -t \"$P\" -n {conns}; else echo 0; fi") if proxy else conns,
        "who | wc -l; cut -d' ' -f1 /proc/loadavg; nproc; free -m | awk '/Mem:/{print $3\"|\"$2}'"
        + deploying_command(v) + "; echo '##'",
    ]
    stats = v.get("stats") or {}
    if stats.get("apps"):  # la clave se lee y se usa en el VPS: nunca viaja a esta PC
        key = re.sub(r"[^A-Za-z0-9_]", "", stats.get("secret_key", "STATS_SECRET"))
        lines.append(f"S=$(grep -m1 '^{key}=' {q(stats.get('secret_file', ''))} 2>/dev/null | cut -d= -f2- | tr -d '\\r\"')")
        for a in stats["apps"]:
            lines.append(f"echo {q(a['name'])}\"|$(curl -s -m 5 -H \"Authorization: Bearer $S\" {q(a['url'])})\"")
    for s in v.get("site_visits") or []:  # sitios sin medidor: IPs distintas en el log de acceso del proxy
        pat = q('"host":"' + s["host"] + '"')
        for w in ("15m", "24h"):
            lines.append(f"docker logs --since {w} {q(proxy)} 2>&1 | grep -F {pat} | grep -o '\"remote_ip\":\"[^\"]*\"' | sort -u | wc -l")
    return "\n".join(lines)


def deploying_command(v):
    """Apps con un deploy en curso: los procesos `<intérprete> .../deploy.sh <app>`, en una sola línea.
    Se mira el segundo campo de cada proceso, así este mismo comando (que también nombra el script) no cuenta."""
    name = re.sub(r"[^A-Za-z0-9_.-]", "", v.get("deploy_script", "")).replace(".", r"\.")
    return "; ps -eo args | awk '$2 ~ /(^|\\/)" + name + "$/ {printf \"%s \", $3}'; echo" if name else ""


def uptime_es(status):
    m = re.search(r"Up (About an?|\d+) (second|minute|hour|day|week|month|year)", status)
    if not m:
        return ""
    n = "1" if m.group(1).startswith("About") else m.group(1)
    return f"hace {n} {UNITS[m.group(2)]}"


async def poll_vps(v, prev):
    p = await asyncio.create_subprocess_exec(
        "ssh", "-i", os.path.expanduser(v.get("key", "~/.ssh/id_ed25519")), "-o", "BatchMode=yes",
        "-o", "ConnectTimeout=10", v["ssh"], vps_command(v),
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, creationflags=NO_WINDOW)
    out, _ = await asyncio.wait_for(p.communicate(), 30)
    ps, apps, stats, meters = out.decode(errors="replace").split("##\n")
    stats = stats.strip().splitlines()
    deploying = set(stats[5].split()) if len(stats) > 5 else set()
    meter_apps = (v.get("stats") or {}).get("apps") or []
    active, lines = {}, meters.strip().splitlines()
    for line in lines[:len(meter_apps)]:
        name, _, raw = line.partition("|")
        try:
            d = json.loads(raw)
            active[name] = {"now": d.get("activeNow"), "day": d.get("activeToday"), "month": d.get("activeMonth")}
        except ValueError:
            pass
    rest = lines[len(meter_apps):]
    for i, s in enumerate(v.get("site_visits") or []):
        try:
            active[s["name"]] = {"now": int(rest[2 * i]), "day": int(rest[2 * i + 1]), "month": None, "visits": True}
        except (ValueError, IndexError):
            pass
    cont = {}
    for line in ps.strip().splitlines():
        name, state, status = line.split("|", 2)
        cont[name] = (state == "running", uptime_es(status), "unhealthy" in status)
    rows = []
    for line in apps.strip().splitlines():
        app, domain = (line.split("|", 1) + [""])[:2]
        # los contenedores de una sola vez (migraciones) que ya terminaron no cuentan
        mine = [c for k, c in cont.items() if k.startswith(app + "-") and "-migrate-" not in k]
        up = any(c[0] for c in mine) and not any(c[0] and c[2] for c in mine) if mine else None
        rows.append({"name": app, "host": domain, "up": up, "uptime": next((c[1] for c in mine if c[0]), ""), "n": len(mine),
                     "active": active.get(app), "deploying": app in deploying})
        if app in deploying:  # durante el deploy no se avisa ni se guarda: al terminar se compara con cómo estaba antes
            continue
        old = prev.get(app)
        if up is not None and old is not None and old != up:
            mod_claude.toast(("Volvió · " if up else "App caída en el VPS · ") + app)
        prev[app] = up
    visitors, ssh, load, cpus, mem = stats[:5]
    used, total = mem.split("|")
    return {"apps": rows, "visitors": int(visitors), "ssh": int(ssh),
            "usersNow": sum((a["active"] or {}).get("now") or 0 for a in rows),
            "usersDay": sum((a["active"] or {}).get("day") or 0 for a in rows),
            "load": round(float(load) / int(cpus) * 100), "ram": round(int(used) / int(total) * 100),
            "ramGb": round(int(used) / 1024, 1), "ramTotal": round(int(total) / 1024), "ts": round(time.time())}


async def run(hub, cfg):
    token = await asyncio.to_thread(gh_token)
    gh_headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json", "User-Agent": "cabina"}
    state = {"repos": [], "repos_t": 0, "etags": {}, "runs": {}}
    health, vps_prev, vps, ci = {}, {}, None, None
    timeout = aiohttp.ClientTimeout(total=15)
    # dos sesiones: el token de GitHub nunca viaja a tus servidores
    async with aiohttp.ClientSession(headers=gh_headers, timeout=timeout) as gh, \
            aiohttp.ClientSession(timeout=timeout) as plain:
        while True:
            if token:
                try:
                    await poll_github(gh, state, (cfg.get("github") or {}).get("days", 60))
                    if (cfg.get("github") or {}).get("runner"):
                        ci = await poll_runner(gh, cfg["github"]["runner"])
                except (aiohttp.ClientError, asyncio.TimeoutError, KeyError, ValueError) as e:
                    print("deploys:", repr(e), flush=True)
            await poll_servers(plain, cfg.get("servers") or [], health)
            v = cfg.get("vps")
            if v and v.get("ssh"):
                try:
                    vps = await poll_vps(v, vps_prev)
                    for a in vps["apps"]:  # sitios estáticos (sin contenedor): se prueba la web
                        if a["up"] is None and a["host"]:
                            try:
                                async with plain.get("https://" + a["host"]) as r:
                                    a["up"], a["uptime"] = r.status < 500, "sitio estático"
                            except (aiohttp.ClientError, asyncio.TimeoutError):
                                a["up"] = False
                except (OSError, ValueError, asyncio.TimeoutError) as e:
                    print("vps:", repr(e), flush=True)
                    vps = dict(vps or {}, error=True)
            hub.publish("deploys", {
                "runs": sorted(state["runs"].values(), key=lambda x: -x["ts"])[:8],
                "servers": list(health.values()), "vps": vps, "ci": ci,
            })
            await asyncio.sleep(60)
