"use strict";
// Cabina: interfaz de la tablet. Recibe por WebSocket solo los temas de la pestaña visible (+ avisos).

const qs = new URLSearchParams(location.search);
const token = qs.get("t") || localStorage.getItem("t") || "";
if (qs.get("t")) localStorage.setItem("t", token);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const ALWAYS = ["alerts", "_ui", "race.state"];
const TOPICS = {
  inicio: ["pc", "net.test", "music", "claude", "weather", "mixer", "yt"], claude: ["claude", "claude.conv"], musica: ["music", "music.queue", "mixer", "spotify", "yt"],
  estrategia: ["race", "race.cars", "race.track"], carrera: [], inversiones: ["investments", "analyst"], finanzas: ["finance", "investments"], deploys: ["deploys"],
  teclas: ["teclas"],
};
const PERM_SECS = 110;
let tab = "inicio", ws = null, offset = 0, fails = 0, uiVer = null, openId = null;
const now = () => Date.now() + offset;
const render = {};

// ---------- Conexión ----------
function connect() {
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws?t=" + encodeURIComponent(token));
  ws.onopen = () => {
    fails = 0;
    $("#offline").classList.remove("on");
    ws.send(JSON.stringify({ hello: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent,
      flexGap: CSS.supports("gap", "1px") && CSS.supports("inset", "0"),
      app: !window.Cabina ? "navegador" : window.Cabina.dictar ? "1.1 o más nueva" : "1.0 (sin actualizar)" } }));
    subscribe();
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.topic === "_time") { offset = m.data * 1000 - Date.now(); return; }
    if (m.topic === "_ui") { if (uiVer === null) uiVer = m.data; else if (m.data !== uiVer) location.reload(); return; }
    if (render[m.topic]) render[m.topic](m.data);
  };
  ws.onclose = () => {
    $("#offline").classList.add("on");
    // si la PC cambió de dirección, la app Android la vuelve a buscar en la red
    if (++fails >= 5 && window.Cabina) { window.Cabina.buscar(); return; }
    setTimeout(connect, 2000);
  };
}
const subscribe = () => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ sub: TOPICS[tab].concat(ALWAYS) })); };
const cmd = (name, action, args) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify({ cmd: name, action, args })); };

// ---------- Pestañas ----------
function show(name) {
  tab = name;
  $$("nav [data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  $$(".tab").forEach((s) => s.classList.toggle("on", s.id === "tab-" + name));
  // el tablero de SimHub solo corre mientras se mira: la tablet es vieja
  $("#simhub").src = name === "carrera" ? "http://" + location.hostname + ":8888/" : "about:blank";
  $("#help").hidden = true;
  subscribe();
  tick();
  if (name === "estrategia") { setRv(autoRv()); if (race) render.race(race); drawMap(); }
  if (name === "inversiones") { drawChart(); if (inv) renderNews(); }
  if (name === "finanzas") drawFinance();
}
$$("nav [data-tab]").forEach((b) => { b.onclick = () => show(b.dataset.tab); });
if (window.Cabina) { $("#salir").hidden = false; $("#salir").onclick = () => window.Cabina.salir(); }
$("[data-help]").onclick = (e) => { e.stopPropagation(); $("#help").hidden = !$("#help").hidden; };
document.addEventListener("click", (e) => { if (!$("#help").contains(e.target)) $("#help").hidden = true; });
// Menú de abajo: se esconde si no tocás la pantalla y vuelve con el primer toque.
let navTimer;
function wakeNav() {
  document.body.classList.remove("nav-off");
  clearTimeout(navTimer);
  navTimer = setTimeout(() => document.body.classList.add("nav-off"), 8000);
}
document.addEventListener("pointerdown", wakeNav, true);
// Los toques dentro del tablero de SimHub no llegan acá: se notan porque el iframe se lleva el foco,
// y se lo devolvemos a la página para enterarnos del próximo toque.
window.addEventListener("blur", () => setTimeout(() => {
  if (document.activeElement !== $("#simhub")) return;
  wakeNav();
  $("#simhub").blur();
}));
wakeNav();

// ---------- Utilidades ----------
const pad = (n) => ("0" + n).slice(-2);
const mmss = (s) => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + pad(s % 60); };
function rate(b) {
  if (b < 1024) return b + " B/s";
  if (b < 1048576) return Math.round(b / 1024) + " KB/s";
  return (b / 1048576).toFixed(1).replace(".", ",") + " MB/s";
}
function ago(ts) {
  const s = now() / 1000 - ts;
  if (s < 60) return "recién";
  if (s < 3600) return "hace " + Math.floor(s / 60) + " min";
  if (s < 172800) return "hace " + Math.floor(s / 3600) + " h";
  return "hace " + Math.floor(s / 86400) + " días";
}
// Firma: cuando un valor discreto cambia, la placa nueva sube a su ranura.
function setPlate(el, text, cls) {
  if (el.textContent === text && el.dataset.c === (cls || "")) return;
  el.textContent = text;
  el.dataset.c = cls || "";
  el.className = "plate " + (cls || "");
  void el.offsetWidth;
  el.classList.add("in");
}

// ---------- Mini gráficos ----------
const hist = { cpu: [], gpu: [], ram: [], net: [] };
function push(k, v) { const h = hist[k]; h.push(v); if (h.length > 60) h.shift(); }
function spark(canvas, data, max) {
  const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || data.length < 2) return;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
  const c = canvas.getContext("2d"), m = max || Math.max.apply(null, data) || 1, step = w / 59;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  c.beginPath();
  data.forEach((v, i) => { const x = w - (data.length - 1 - i) * step, y = h - (v / m) * (h - 4) - 2; i ? c.lineTo(x, y) : c.moveTo(x, y); });
  c.strokeStyle = "rgba(0,0,0,.55)"; c.lineWidth = 2; c.stroke();
  c.lineTo(w, h); c.lineTo(w - (data.length - 1) * step, h); c.closePath();
  c.fillStyle = "rgba(0,0,0,.07)"; c.fill();
}

// ---------- PC ----------
const PC_KEYS = [["cpu", "CPU"], ["gpu", "GPU"], ["ram", "RAM"], ["net", "Red"]];
$$("[data-pc]").forEach((root) => {
  PC_KEYS.forEach(([k, label]) => {
    const d = document.createElement("div");
    d.className = "pl";
    d.dataset.k = k;
    d.innerHTML = '<canvas></canvas><span class="pl-l"></span><span class="pl-v num"></span><span class="pl-s"></span>';
    $(".pl-l", d).textContent = label;
    root.appendChild(d);
  });
});
function setPl(root, k, val, sub, hot) {
  const t = $('[data-k="' + k + '"]', root);
  $(".pl-v", t).textContent = val;
  const s = $(".pl-s", t);
  s.textContent = sub;
  s.classList.toggle("hot", !!hot);
}
render.pc = (d) => {
  const g = d.gpu || { load: 0, temp: null, mem: 0, watts: 0 };
  push("cpu", d.cpu); push("gpu", g.load); push("ram", d.ram); push("net", d.down);
  $$("[data-pc]").forEach((root) => {
    if (!root.offsetParent) return;
    setPl(root, "cpu", d.cpu + "%", "Uso del procesador");
    setPl(root, "gpu", g.load + "%", (g.temp != null ? g.temp + " °C · " : "") + g.watts + " W", g.temp >= 80);
    setPl(root, "ram", d.ram + "%", d.ramGb.toString().replace(".", ",") + " de " + d.ramTotal + " GB");
    setPl(root, "net", rate(d.down), netTestText() || "Subida " + rate(d.up));
    PC_KEYS.forEach(([k]) => spark($('[data-k="' + k + '"] canvas', root), hist[k], k === "net" ? 0 : 100));
  });
};
// Tocar Red mide la velocidad de internet; el resultado queda un minuto debajo.
let netTest = null;
function netTestText() {
  const t = netTest;
  if (!t || now() - t.at * 1000 > 60000) return "";
  return t.run ? "Midiendo…" : t.error || "Internet " + t.down + " Mb/s · " + t.ping + " ms";
}
render["net.test"] = (d) => { netTest = d; };
$$('[data-pc] [data-k="net"]').forEach((el) => { el.onclick = () => cmd("pc", "speedtest"); });

// ---------- Teclas ----------
const KEY_PC = [["mic", "Micrófono"], ["shot", "Captura"], ["lock", "Bloquear"], ["awake", "No dormir"]];
function keyBtn(name, sub, on, onclick) {
  const b = document.createElement("button");
  b.className = "key" + (on ? " on" : "");
  b.innerHTML = '<span class="k-n"></span><span class="k-s"></span>';
  $(".k-n", b).textContent = name;
  $(".k-s", b).textContent = sub;
  b.onclick = onclick;
  return b;
}
render.teclas = (d) => {
  const root = $("#tab-teclas");
  root.textContent = "";
  const group = (title, keys) => {
    const h = document.createElement("h2");
    h.textContent = title;
    const g = document.createElement("div");
    g.className = "kg";
    keys.forEach((k) => g.appendChild(k));
    root.append(h, g);
  };
  // con el simulador abierto, lo que abre ventanas no anda: un toque sin querer te saca de la carrera
  const race = (b) => { if (d.racing) { b.disabled = true; $(".k-s", b).textContent = "En carrera"; } return b; };
  const open = (g, list) => list.map((name, i) => race(keyBtn(name, "", false, function () {
    cmd("teclas", "abrir", { g: g, i: i });
    const s = $(".k-s", this);
    s.textContent = "Abriendo…";
    setTimeout(() => { s.textContent = ""; }, 2000);
  })));
  if (d.proyectos.length) group("Claude Code", open("proyectos", d.proyectos));
  if (d.apps.length) group("Apps", open("apps", d.apps));
  const sub = { mic: d.mic === null ? "No hay" : d.mic ? "Apagado" : "Encendido", awake: d.awake ? "Activado" : "" };
  group("PC", KEY_PC.map(([k, name]) => {
    const b = keyBtn(name, sub[k] || "", (k === "mic" && d.mic) || (k === "awake" && d.awake), () => cmd("teclas", k));
    return k === "shot" || k === "lock" ? race(b) : b;
  }));
};

// ---------- Música ----------
const ICON = (p) => '<svg viewBox="0 0 24 24" aria-hidden="true">' + p + "</svg>";
const MUSIC_HTML =
  '<img class="art" alt="Tapa del disco"><div class="mi"><div class="m-title"></div><div class="m-artist"></div>' +
  '<div class="m-ad" hidden><span class="m-ad-t">Anuncio</span><button class="yt-skip">Saltar anuncio</button></div>' +
  '<div class="m-bar"><i></i></div><div class="m-times num"><span class="t-pos">0:00</span><span class="t-dur">0:00</span></div>' +
  '<div class="m-ctl"><button data-m="prev" aria-label="Anterior">' + ICON('<path d="M6 6h2v12H6zM9.5 12 18 6v12z"/>') + "</button>" +
  '<button data-m="toggle" class="play" aria-label="Reproducir o pausar">' + ICON('<path class="i-play" d="M8 5v14l11-7z"/><path class="i-pause" d="M6 5h4v14H6zM14 5h4v14h-4z"/>') + "</button>" +
  '<button data-m="next" aria-label="Siguiente">' + ICON('<path d="M16 6h2v12h-2zM6 18l8.5-6L6 6z"/>') + "</button>" +
  '<button data-spa="like" class="spa sp-like" aria-label="Me gusta">' +
  ICON('<path d="M12 20.3l-1.2-1.1C6.4 15.2 3.5 12.6 3.5 9.4 3.5 6.8 5.5 4.8 8.1 4.8c1.5 0 2.9.7 3.9 1.8 1-1.1 2.4-1.8 3.9-1.8 2.6 0 4.6 2 4.6 4.6 0 3.2-2.9 5.8-7.3 9.8z"/>') + "</button>" +
  '<button data-spa="radio" class="spa" aria-label="Radio de este tema">' +
  ICON('<path d="M20 6H8.3l8.3-3.4-.7-1.9L3.2 5.9C2.5 6.2 2 6.9 2 7.7V20c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2zM7 19a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm13-7h-2v-2h-2v2H4V8h16v4z"/>') + "</button>" +
  '<button data-spa="shuffle" class="spa sp-shuffle" aria-label="Aleatorio">' +
  ICON('<path d="M10.6 9.2 5.4 4 4 5.4l5.2 5.2zM14.5 4l2 2L4 18.6 5.4 20 18 7.5l2 2V4zm.3 9.4-1.4 1.4 3.1 3.1-2 2.1H20v-5.5l-2 2z"/>') + "</button></div>" +
  '<div class="m-vol">' + ICON('<path d="M4 9v6h4l5 5V4L8 9zm12.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z"/>') +
  '<input type="range" class="vol" min="0" max="100" data-key="music" aria-label="Volumen de la música"></div></div>' +
  '<div class="m-empty">Nada sonando</div>';
$$("[data-music]").forEach((el) => { el.innerHTML = MUSIC_HTML; el.classList.add("idle"); });
$$("[data-m]").forEach((b) => { b.onclick = () => cmd("music", b.dataset.m); });
$$("[data-spa]").forEach((b) => {
  b.onclick = () => {
    cmd("spotify", b.dataset.spa);
    if (b.dataset.spa === "like") $$(".sp-like").forEach((x) => x.classList.toggle("liked"));
    else if (b.dataset.spa === "shuffle") $$(".sp-shuffle").forEach((x) => x.classList.toggle("on"));
    else toast("Armando una radio del mismo estilo…", false);
  };
});

let music = null;
render.music = (d) => {
  music = d;
  $$("[data-music]").forEach((el) => {
    el.classList.toggle("idle", !d.active);
    if (!d.active) return;
    const img = $(".art", el);
    if (d.art && img.getAttribute("src") !== d.art) img.src = d.art;
    img.style.visibility = d.art ? "visible" : "hidden";
    $(".m-title", el).textContent = d.title;
    $(".m-artist", el).textContent = [d.artist, d.app].filter(Boolean).join(" · ");
    $(".play", el).classList.toggle("playing", d.playing);
    el.classList.toggle("spotify", !!d.sp);
    $(".sp-like", el).classList.toggle("liked", !!(d.sp && d.sp.liked));
    $(".sp-like", el).setAttribute("aria-label", d.sp && d.sp.liked ? "Sacar de Me gusta" : "Me gusta");
    $(".sp-shuffle", el).classList.toggle("on", !!(d.sp && d.sp.shuffle));
    $(".t-dur", el).textContent = mmss(d.dur);
  });
  tick();
};
const musicPos = () => (music && music.active ? (music.playing ? now() / 1000 - music.start : music.pos) : 0);
// Lo que sigue (cola de Spotify, o playlist y sugeridos de YouTube): si hay, lo que suena se achica y la tira va abajo
function queueCard() {
  const li = document.createElement("li");
  li.innerHTML = '<img alt=""><div class="q-n"></div><div class="q-s"></div>';
  return li;
}
render["music.queue"] = (q) => {
  $("#m-next").hidden = !q.length;
  $(".mleft").classList.toggle("has-q", q.length > 0);
  $("#q-src").textContent = music && music.sp ? "Cola de Spotify" : "YouTube";
  slots($("#q-rows"), 5, queueCard).forEach((li, i) => {
    const t = q[i], img = $("img", li);
    li.classList.toggle("empty", !t);
    if (t && t.img) { if (img.getAttribute("src") !== t.img) img.src = t.img; } else img.removeAttribute("src");
    $(".q-n", li).textContent = t ? t.name : "";
    $(".q-s", li).textContent = t ? t.sub : "";
  });
};

// ---------- Claude ----------
const STATES = {
  trabajando: ["Trabaja", "st-go"], esperando: ["Espera", "st-wait"],
  quieto: ["Quieto", "st-idle"], permiso: ["Permiso", "st-box"], responde: ["Te espera", "st-call"],
};
function makeRow() {
  const li = document.createElement("li");
  li.className = "empty";
  li.innerHTML = '<span class="slot"><span class="plate"></span></span><div class="s-txt"><div class="s-title"></div><div class="s-meta"></div></div><span class="rc">RC</span>';
  li.onclick = () => {
    if (!li.dataset.id) return;
    openId = li.dataset.id;
    cmd("claude", "open", { id: openId });
    if (tab !== "claude") show("claude");
    $$(".sess li").forEach((x) => x.classList.toggle("sel", x.dataset.id === openId));
  };
  return li;
}
let sessions = [];
function renderSessions() {
  $$("[data-sess]").forEach((ol) => {
    const n = +ol.dataset.sess;
    while (ol.children.length < n) ol.appendChild(makeRow());
    for (let i = 0; i < n; i++) {
      const li = ol.children[i], s = sessions[i];
      li.classList.toggle("empty", !s);
      li.dataset.id = s ? s.id : "";
      li.classList.toggle("sel", !!s && s.id === openId);
      if (!s) continue;
      const st = STATES[s.state] || STATES.esperando;
      setPlate($(".plate", li), st[0], st[1]);
      $(".s-title", li).textContent = s.title;
      $(".s-meta", li).textContent = [s.project, ago(s.ts)].filter(Boolean).join(" · ");
      $(".rc", li).classList.toggle("on", !!s.rc);
    }
  });
  const busy = sessions.filter((s) => s.state === "trabajando").length;
  $("[data-cc-count]").textContent = sessions.length ? busy + " trabajando · " + sessions.length + " abiertas" : "Sin sesiones";
}

const LIMITS = [["five_hour", "5 h"], ["seven_day", "Semana"], ["fable", "Fable"]];
function resetLabel(iso) {
  const d = new Date(iso), h = pad(d.getHours()) + ":" + pad(d.getMinutes());
  if (d - now() < 864e5) return "renueva " + h;
  return "renueva " + d.toLocaleDateString("es-AR", { weekday: "short" }).replace(".", "") + " " + h;
}
function renderLimits(u) {
  $$("[data-limits]").forEach((el) => {
    if (!el.children.length) {
      LIMITS.forEach(([k, l]) => {
        const row = document.createElement("div");
        row.className = "lim na";
        row.dataset.k = k;
        row.innerHTML = '<span class="lim-l"></span><div class="lim-track"><div class="lim-plate num"></div></div><span class="lim-r"></span>';
        $(".lim-l", row).textContent = l;
        el.appendChild(row);
      });
    }
    LIMITS.forEach(([k]) => {
      const row = $('[data-k="' + k + '"]', el), d = u && u[k];
      row.style.display = !d && k === "fable" ? "none" : ""; // cuenta sin límite propio de Fable: sin fila
      row.classList.toggle("na", !d);
      if (!d) { $(".lim-r", row).textContent = "sin dato"; return; }
      const p = $(".lim-plate", row);
      p.style.width = Math.min(100, d.pct) + "%";
      p.className = "lim-plate num" + (d.pct >= 95 ? " crit" : d.pct >= 80 ? " warn" : "");
      p.textContent = d.pct + "%";
      $(".lim-r", row).textContent = d.resets ? resetLabel(d.resets) : "";
    });
  });
}
render.claude = (d) => { sessions = d.sessions || []; renderSessions(); renderLimits(d.usage); updateSay(); };

render["claude.conv"] = (d) => {
  const box = $("#conv");
  box.textContent = "";
  if (!d) {
    $("#conv-title").textContent = "Conversación";
    const e = document.createElement("div");
    e.className = "conv-empty";
    e.textContent = "Tocá una sesión";
    box.appendChild(e);
    return;
  }
  openId = d.id;
  updateSay();
  $("#conv-title").textContent = d.title;
  d.msgs.forEach((m) => {
    const div = document.createElement("div");
    div.className = "msg m-" + m.who;
    div.textContent = m.text;
    box.appendChild(div);
  });
  box.scrollTop = box.scrollHeight;
};

// ---------- Sonido (sin archivos: tonos generados) ----------
let ac = null;
function audio() {
  if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
  if (ac.state === "suspended") ac.resume();
  return ac;
}
document.addEventListener("pointerdown", audio, { once: true });
function beep(freqs, dur = 0.14) {
  const a = audio();
  if (!a) return;
  let t = a.currentTime;
  freqs.forEach((f) => {
    const o = a.createOscillator(), g = a.createGain();
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.3, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g); g.connect(a.destination);
    o.start(t); o.stop(t + dur + 0.02);
    t += dur + 0.06;
  });
}

// ---------- Avisos y permisos ----------
let perms = [], lastPermBeep = 0;
const seen = new Set();
function toast(text, sound) {
  const el = document.createElement("div");
  el.className = "toast in";
  el.textContent = text;
  $("#toasts").prepend(el);
  if (sound) beep([660, 990]);
  setTimeout(() => el.remove(), 7000);
}
render.alerts = (d) => {
  const before = perms.length ? perms[0].id : null;
  perms = d.perm || [];
  if (perms.length && perms[0].id !== before) { beep([880, 660, 880]); lastPermBeep = now(); }
  renderPerm();
  (d.toasts || []).forEach((t) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    if (now() / 1000 - t.ts < 20) toast(t.text, t.sound);
  });
  const b = $("#badge");
  b.hidden = !perms.length;
  b.textContent = perms.length;
};
let permShown = null;
function optRow(num, text, cls, sub) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "opt " + (cls || "");
  b.innerHTML = "<b></b><span></span>";
  $("b", b).textContent = num;
  $("span", b).textContent = text;
  if (sub) { const sm = document.createElement("small"); sm.textContent = sub; $("span", b).appendChild(sm); }
  return b;
}
// Las mismas opciones que la terminal: permisos (Sí / Sí, y no volver a preguntar / No / No, y decirle qué hacer)
// o las preguntas de Claude con sus opciones.
function renderPerm() {
  const box = $("#perm"), p = perms[0];
  box.hidden = !p;
  if (!p) { permShown = null; return; }
  if (permShown === p.id) { tickPerm(); return; }
  permShown = p.id;
  const ch = p.choices || { kind: "perm", always: [] }, ask = ch.kind === "ask";
  $("#perm-h").textContent = ask ? "Claude pregunta" : "Permiso";
  $("#perm-proj").textContent = p.project;
  $("#perm-tool").textContent = ask ? "" : p.tool;
  $("#perm-detail").hidden = ask;
  $("#perm-detail").textContent = p.detail;
  $("#perm-say").hidden = true;
  $("#perm-msg").value = "";
  const qs = $("#perm-qs"), opts = $("#perm-opts");
  qs.textContent = "";
  opts.textContent = "";
  box.classList.toggle("split", !ask);
  let tail = opts;
  if (!ask) {
    // Mitad izquierda: un botón enorme, fácil de pegarle sin apuntar: "Sí siempre" si Claude Code lo ofrece
    // (abajo dice qué queda permitido); si no, "Sí". Mitad derecha: el resto, con el Sí de una sola vez arriba.
    const always = ch.always || [], allow = () => decide({ choice: "allow" });
    const yes = always.length ? optRow(1, "Sí siempre", "yes big", always[0].replace(/^Sí, y /, "")) : optRow(1, "Sí", "yes big");
    yes.onclick = always.length ? () => decide({ choice: "always", index: 0 }) : allow;
    tail = document.createElement("div");
    tail.className = "perm-rest";
    opts.append(yes, tail);
    let n = 2;
    const add = (text, cls, fn) => { const b = optRow(n++, text, cls); b.onclick = fn; tail.appendChild(b); };
    if (always.length) add("Sí, solo esta vez", "", allow);
    always.slice(1).forEach((label, i) => add(label, "", () => decide({ choice: "always", index: i + 1 })));
    add("No", "no", () => decide({ choice: "deny" }));
    add("No, y decirle qué hacer", "", () => { $("#perm-say").hidden = false; $("#perm-msg").focus(); });
  } else {
    const answers = {}, single = ch.questions.length === 1 && !ch.questions[0].multi;
    const send = optRow("", "Enviar respuestas", "yes");
    send.disabled = true;
    send.onclick = () => decide({ choice: "answers", answers });
    ch.questions.forEach((q) => {
      const w = document.createElement("div");
      w.className = "perm-q";
      w.innerHTML = "<h3></h3><p></p><div class=perm-qo></div>";
      $("h3", w).textContent = q.header;
      $("p", w).textContent = q.q + (q.multi ? " (podés elegir varias)" : "");
      q.options.forEach((o, i) => {
        const b = optRow(i + 1, o.label, "", o.desc);
        b.onclick = () => {
          if (q.multi) b.classList.toggle("sel");
          else $$(".opt", w).forEach((x) => x.classList.toggle("sel", x === b));
          const sel = $$(".opt.sel", w).map((x) => o && x.dataset.label);
          if (sel.length) answers[q.q] = sel.join(", "); else delete answers[q.q];
          send.disabled = Object.keys(answers).length < ch.questions.length;
          if (single) decide({ choice: "answers", answers }); // una sola pregunta: tocar es responder
        };
        b.dataset.label = o.label;
        $(".perm-qo", w).appendChild(b);
      });
      qs.appendChild(w);
    });
    if (!single) opts.appendChild(send);
  }
  const pc = optRow("", "Responder en la PC", "pc");
  pc.onclick = () => decide({ choice: "pc" });
  tail.appendChild(pc);
  $("#perm-count").textContent = perms.length > 1 ? "+" + (perms.length - 1) + " más esperando" : "";
  tickPerm();
}
function tickPerm() {
  const p = perms[0];
  if (!p) return;
  const total = p.wait || PERM_SECS, left = Math.max(0, total - (now() / 1000 - p.ts));
  $("#perm-bar").style.width = (left / total) * 100 + "%";
  $("#perm-left").textContent = left > 0 ? "Si no respondés en " + mmss(left) + ", sigue en la PC" : "Sigue en la PC";
  if (now() - lastPermBeep > 10000) { beep([880, 660]); lastPermBeep = now(); }
}
function decide(args) {
  const p = perms[0];
  if (!p) return;
  cmd("claude", "decide", Object.assign({ id: p.id }, args));
  perms.shift();
  permShown = null;
  renderPerm();
}
$("#perm-say").onsubmit = (e) => { e.preventDefault(); decide({ choice: "deny", message: $("#perm-msg").value }); };

// ---------- Reloj: una vez por segundo, solo lo visible ----------
function tick() {
  const d = new Date(now());
  if (tab === "inicio") {
    $("#hora").textContent = pad(d.getHours()) + ":" + pad(d.getMinutes());
    const f = d.toLocaleDateString("es-AR", { weekday: "long", day: "numeric", month: "long" });
    $("#fecha").textContent = f.charAt(0).toUpperCase() + f.slice(1);
  }
  if (music && music.active && music.dur) {
    const p = Math.min(musicPos(), music.dur);
    $$("[data-music]").forEach((el) => {
      if (!el.offsetParent) return;
      $(".m-bar i", el).style.width = (p / music.dur) * 100 + "%";
      $(".t-pos", el).textContent = mmss(p);
    });
  }
  tickPerm();
}
setInterval(tick, 1000);

// ---------- Clima ----------
// Íconos dibujados (no emojis): sol, luna, nubes, lluvia, tormenta, nieve, niebla.
const SUN = '<circle cx="12" cy="12" r="4.6" fill="#ffd21f"/><path d="M12 1.8v2.6M12 19.6v2.6M1.8 12h2.6M19.6 12h2.6M4.8 4.8l1.8 1.8M17.4 17.4l1.8 1.8M4.8 19.2l1.8-1.8M17.4 6.6l1.8-1.8" stroke="#ffd21f" stroke-width="2" stroke-linecap="round"/>';
const MOON = '<path d="M19.5 15.2A8 8 0 0 1 8.8 4.5a8 8 0 1 0 10.7 10.7z" fill="#fff8ec"/>';
const CLOUD = (y, c) => '<path transform="translate(0 ' + y + ')" d="M6.4 19h11.2a4.4 4.4 0 0 0 .5-8.8A6 6 0 0 0 6.5 11.4 3.8 3.8 0 0 0 6.4 19z" fill="' + c + '"/>';
const WX_ICONS = {
  clear: (day) => (day ? SUN : MOON),
  partly: (day) => '<g transform="translate(-2.5 -3.5) scale(.78)">' + (day ? SUN : MOON) + "</g>" + CLOUD(1.5, "#fff8ec"),
  cloud: () => CLOUD(-1, "#fff8ec"),
  rain: () => CLOUD(-4, "#d2cbb9") + '<path d="M8 17.5l-1.4 3.6M12.2 17.5l-1.4 3.6M16.4 17.5 15 21.1" stroke="#9cc4ff" stroke-width="2" stroke-linecap="round"/>',
  storm: () => CLOUD(-4, "#d2cbb9") + '<path d="M12.8 14.5 9.2 19.6h3l-1 4 4.4-6h-3l1.3-3.1z" fill="#ffd21f"/>',
  snow: () => CLOUD(-4, "#fff8ec") + '<g fill="#fff8ec"><circle cx="8" cy="19" r="1.2"/><circle cx="12" cy="21" r="1.2"/><circle cx="16" cy="19" r="1.2"/></g>',
  fog: () => '<path d="M4 9h16M3 13h18M5 17h14" stroke="#d2cbb9" stroke-width="2.2" stroke-linecap="round"/>',
};
const WX_WORDS = { despejado: "clear", soleado: "clear", clear: "clear", sunny: "clear", parcial: "partly", partly: "partly",
  nublado: "cloud", cloudy: "cloud", lluvia: "rain", llovizna: "rain", rain: "rain", tormenta: "storm", granizo: "storm",
  storm: "storm", nieve: "snow", snow: "snow", niebla: "fog", fog: "fog" };
function wxKind(c) {
  if (c <= 1) return "clear";
  if (c === 2) return "partly";
  if (c === 3) return "cloud";
  if (c === 45 || c === 48) return "fog";
  if (c >= 95) return "storm";
  if ((c >= 71 && c <= 77) || c === 85 || c === 86) return "snow";
  return "rain";
}
function wxSvg(d, day) {
  const kind = d.code != null ? wxKind(d.code) : WX_WORDS[String(d.icon || "").toLowerCase()];
  return kind ? '<svg viewBox="-4 -4 32 32" overflow="visible">' + WX_ICONS[kind](day !== false) + "</svg>" : "";
}
let wx = null;
render.weather = (d) => {
  wx = d;
  $("#wx").hidden = false;
  $("#wx-ico").innerHTML = wxSvg(d, d.day);
  $("#wx-t").textContent = d.temp != null ? d.temp + "°" : "";
  $("#wx-d").textContent = d.text;
  $("#wx-r").textContent = [d.max != null && "Máx " + d.max + "°", d.min != null && "Mín " + d.min + "°",
    d.rain != null && "Lluvia " + d.rain + " %"].filter(Boolean).join(" · ");
  if (dt && dt.kind === "wx") paintDetail();
};
$("#wx").onclick = () => { if (wx && wx.week) openDetail("wx"); };

// ---------- Volumen ----------
// Mientras movés una barra, lo que llega de la PC no la pisa por 1,5 s.
const touched = {};
function bindVol(input, send) {
  let last = 0;
  input.oninput = () => {
    touched[input.dataset.key] = Date.now();
    input.style.setProperty("--v", input.value + "%");
    if (Date.now() - last > 120) { last = Date.now(); send(+input.value); }
  };
  input.onchange = () => send(+input.value);
}
function setVol(input, v, muted) {
  if (Date.now() - (touched[input.dataset.key] || 0) > 1500) { input.value = v; input.style.setProperty("--v", v + "%"); }
  input.classList.toggle("muted", !!muted);
}
const sameApp = (exe, app) => !!app && exe.toLowerCase().startsWith(app.toLowerCase().slice(0, 5));
$$('[data-key="music"]').forEach((el) => bindVol(el, (vol) => music && cmd("mixer", "set", { app: music.app, vol })));

const SPK = ICON('<path d="M4 9v6h4l5 5V4L8 9zm12.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4z"/>');
const SPK_OFF = ICON('<path d="M4 9v6h4l5 5V4L8 9zm15.6 3 2.1-2.1-1.4-1.4-2.1 2.1-2.1-2.1-1.4 1.4 2.1 2.1-2.1 2.1 1.4 1.4 2.1-2.1 2.1 2.1 1.4-1.4z"/>');
let mixKeys = "";
render.mixer = (d) => {
  const rows = [{ key: "master", name: "General", vol: d.master.vol, mute: d.master.mute, pages: [] }]
    .concat(d.apps.map((a) => ({ key: a.exe, name: a.name, vol: a.vol, mute: a.mute, pages: a.pages })));
  const box = $("#mix"), keys = rows.map((r) => r.key).join("|");
  if (keys !== mixKeys) {
    mixKeys = keys;
    box.textContent = "";
    rows.forEach((r) => {
      const el = document.createElement("div");
      el.className = "mx" + (r.key === "master" ? " master" : "");
      el.dataset.key = r.key;
      el.innerHTML = '<div class="mx-head"><span class="mx-name"></span><span class="mx-val num"></span><button class="mx-mute"></button></div>' +
        '<div class="mx-page"></div><input type="range" class="vol" min="0" max="100">';
      $(".mx-name", el).textContent = r.name;
      const input = $("input", el), args = r.key === "master" ? { master: true } : { exe: r.key };
      input.dataset.key = "mx:" + r.key;
      input.setAttribute("aria-label", "Volumen de " + r.name);
      bindVol(input, (vol) => cmd("mixer", "set", Object.assign({ vol }, args)));
      $(".mx-mute", el).onclick = () => cmd("mixer", "mute", args);
      box.appendChild(el);
    });
  }
  rows.forEach((r) => {
    const el = $('[data-key="' + CSS.escape(r.key) + '"]', box);
    setVol($("input", el), r.vol, r.mute);
    $(".mx-val", el).textContent = r.mute ? "Mudo" : r.vol + "%";
    const b = $(".mx-mute", el);
    b.classList.toggle("on", r.mute);
    b.innerHTML = r.mute ? SPK_OFF : SPK;
    b.setAttribute("aria-label", (r.mute ? "Activar " : "Silenciar ") + r.name);
    $(".mx-page", el).textContent = r.pages.join(" · ");
  });
  const m = music && d.apps.find((a) => sameApp(a.exe, music.app));
  $$('[data-key="music"]').forEach((el) => {
    el.closest(".m-vol").style.visibility = m ? "visible" : "hidden";
    if (m) setVol(el, m.vol, m.mute);
  });
};

// ---------- Filas fijas: las ranuras vacías se ven como rieles ----------
function slots(ol, n, make) {
  while (ol.children.length < n) { const li = make(); li.classList.add("empty"); ol.appendChild(li); }
  while (ol.children.length > n) ol.lastElementChild.remove(); // al pasar a menos filas, no quedan las viejas con datos de antes
  return Array.from(ol.children).slice(0, n);
}
const num = (x, d = 0) => Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (x) => "US$ " + num(x);
const signed = (x, d = 1, suf = " %") => (x >= 0 ? "+" : "−") + num(Math.abs(x), d) + suf;
const lapTime = (s) => (s > 0 ? Math.floor(s / 60) + ":" + ("0" + (s % 60).toFixed(3)).slice(-6).replace(".", ",") : "—");

// ---------- Carrera (iRacing) ----------
let raceOn = null, raceView = "rel", race = null, track = null, cars = [], mapPath = null;
// Dos vistas: Carrera (relativos, mapa, combustible) y Qualy (tabla de tiempos). Arranca en la del tipo de sesión
// y se alterna tocando la pantalla. gapMode: qué referencia muestra la placa de diferencia.
let rv = "race", raceType = null, gapMode = 0;
const autoRv = () => (race && race.hdr.type !== "Race" ? "qualy" : "race");
function setRv(v) { rv = v; $("#tab-estrategia").classList.toggle("qualy", v === "qualy"); }
$("#tab-estrategia").addEventListener("click", (e) => {
  if (e.target.closest("button, .race-off")) return;
  setRv(rv === "qualy" ? "race" : "qualy");
  if (race) render.race(race);
  drawMap();
});
$("#r-gap").onclick = () => { gapMode++; if (race) render.race(race); };
render["race.state"] = (d) => {
  $$(".race-off").forEach((el) => el.classList.toggle("on", !d.on));
  if (raceOn !== null && d.on && !raceOn) show("carrera");
  if (raceOn && !d.on && (tab === "carrera" || tab === "estrategia")) show("inicio");
  if (raceOn === null && d.on) show("carrera");
  raceOn = d.on;
};
$$("[data-rv]").forEach((b) => {
  b.onclick = () => {
    raceView = b.dataset.rv;
    $$("[data-rv]").forEach((x) => x.classList.toggle("on", x === b));
    if (race) render.race(race);
  };
});
function raceRow() {
  const li = document.createElement("li");
  li.innerHTML = '<span class="r-p num"></span><span class="r-num num"></span><div class="r-txt"><div class="r-name"></div><div class="r-meta"></div></div><span class="r-best num"></span><span class="r-gap num"></span>';
  return li;
}
const TYPE_ES = { Race: "Carrera", Practice: "Práctica", "Open Qualify": "Clasificación", "Lone Qualify": "Clasificación", Qualify: "Clasificación", "Offline Testing": "Prueba", Warmup: "Calentamiento" };
render.race = (d) => {
  race = d;
  const h = d.hdr, isRace = h.type === "Race";
  if (h.type !== raceType) { raceType = h.type; gapMode = 0; setRv(autoRv()); } // sesión nueva: la vista que le toca
  const q = rv === "qualy", rel = !q && raceView === "rel";
  $("#r-title").textContent = h.track || "Carrera";
  const lap = h.laps ? "Vuelta " + h.lap + "/" + h.laps : h.timeRem != null ? "Quedan " + mmss(h.timeRem) : "Vuelta " + h.lap;
  $("#r-sub").textContent = [TYPE_ES[h.type] || h.type, lap].concat(q ? [] : ["Mejor " + lapTime(h.best)]).join(" · "); // en Qualy tu mejor ya está en la tabla
  $("#r-pos").textContent = h.pos > 0 ? "P" + h.pos : "";
  const rows = rel ? d.rel : d.std;
  slots($("#r-rows"), rel ? 7 : 13, raceRow).forEach((li, i) => {
    const r = rows[i];
    li.className = r ? (r.me ? "me" : "") + (r.pit ? " pit" : "") + (r.lap > 0 ? " lap-up" : r.lap < 0 ? " lap-down" : "") : "empty";
    if (!r) return;
    $(".r-p", li).textContent = r.pos > 0 ? r.pos : "";
    $(".r-num", li).textContent = "#" + r.num;
    $(".r-name", li).textContent = r.name;
    const box = r.pit ? "en boxes" : "";
    const meta = q ? ["Última " + lapTime(r.last), box]
      : r.me ? ["Última " + lapTime(h.last), "Mejor " + lapTime(h.best)]
      : rel ? [r.lic, r.ir ? num(r.ir / 1000, 1) + "k" : "", r.lap > 0 ? "una vuelta adelante" : r.lap < 0 ? "una vuelta atrás" : "", box]
      : ["Última " + lapTime(r.last), "Mejor " + lapTime(r.best), box];
    $(".r-meta", li).textContent = meta.filter(Boolean).join(" · ");
    $(".r-best", li).textContent = q ? lapTime(r.best) : "";
    // fuera de carrera la diferencia es entre mejores vueltas: va con milésimas
    $(".r-gap", li).textContent = r.me && !q ? "" : rel ? num(r.gap, 1) : r.gap > 0 ? "+" + num(r.gap, isRace ? 1 : 3) : "";
  });
  // Placa de diferencia. En carrera: el rival de adelante (por puesto). Fuera de carrera: la mejor vuelta de la
  // sesión. Al tocarla pasa a la referencia siguiente; "en vivo" es el delta de la vuelta que estás dando.
  const lv = d.live || {}, p1 = d.p1, modes = isRace ? ["riv", "best", "mine"] : ["best", "mine"];
  const mode = modes[gapMode % modes.length];
  const sg = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + num(Math.abs(x), 2);
  let gl, gv = "—", gu = "", gs = "";
  if (mode === "riv") {
    const a = lv.ahead, b = lv.behind, m = a || b; // si vas primero, el número es el de atrás
    const who = (r) => "P" + r.pos + " " + r.name, laps = (r) => (r.laps > 1 ? " vueltas" : " vuelta");
    gl = a ? "Adelante · " + who(a) : b ? "Vas primero · atrás " + who(b) : "Sin rivales";
    if (m) { gv = m.laps ? m.laps : num(m.gap, 1); gu = m.laps ? laps(m) : " s"; }
    if (a) gs = b ? "Atrás · " + who(b) + " · " + (b.laps ? b.laps + laps(b) : num(b.gap, 1) + " s") : "Vas último";
  } else if (mode === "best") {
    const gap = p1 && h.best > 0 ? h.best - p1.best : null, on = gap != null && lv.delta != null;
    gl = "Mejor vuelta" + (on ? " · en vivo" : "");
    if (gap != null) gv = sg(on ? gap + lv.delta : gap);
    gs = p1 ? (p1.me ? "Es tuya" : p1.name) + " · " + lapTime(p1.best) : "Nadie marcó tiempo";
  } else {
    gl = "Tu mejor vuelta" + (lv.delta != null ? " · en vivo" : "");
    if (lv.delta != null) gv = sg(lv.delta);
    gs = "Mejor " + lapTime(h.best) + " · Última " + lapTime(h.last);
  }
  $("#g-l").textContent = gl;
  $("#g-v").textContent = gv;
  $("#g-u").textContent = gu;
  $("#g-s").textContent = gs;
  const f = d.fuel;
  $("#f-laps").textContent = f.lapsLeft != null ? num(f.lapsLeft, 1) : "—";
  $("#f-sub").textContent = num(f.fuel, 1) + " L" + (f.avg ? " · " + num(f.avg, 2) + " L por vuelta" : " · midiendo consumo");
  $("#f-need").textContent = f.need == null ? (f.toGo != null ? "Faltan " + num(f.toGo, 1) + " vueltas" : "")
    : f.need > 0 ? "Cargá " + num(f.need, 1) + " L para terminar" : "Te alcanza para terminar";
};
render["race.track"] = (d) => {
  track = d;
  mapPath = null;
  const msg = $("#r-msg");
  msg.hidden = !!d.pts;
  msg.textContent = "Grabando el mapa de esta pista: completá una vuelta limpia (" + d.rec + " %)";
  drawMap();
};
render["race.cars"] = (d) => { cars = d; drawMap(); };
function drawMap() {
  const cv = $("#r-canvas");
  if (!track || !track.pts || !cv.offsetParent) return;
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr) || !mapPath) {
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const pts = track.pts, xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const bw = Math.max.apply(null, xs), bh = Math.max.apply(null, ys), pad = 22;
    const s = Math.min((w - 2 * pad) / (bw || 1), (h - 2 * pad) / (bh || 1));
    const ox = (w - bw * s) / 2, oy = (h - bh * s) / 2;
    mapPath = { xy: pts.map((p) => [ox + p[0] * s, h - (oy + p[1] * s)]) };
    mapPath.p2d = new Path2D();
    mapPath.xy.forEach((p, i) => (i ? mapPath.p2d.lineTo(p[0], p[1]) : mapPath.p2d.moveTo(p[0], p[1])));
    mapPath.p2d.closePath();
  }
  const c = cv.getContext("2d"), xy = mapPath.xy, n = xy.length;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  c.lineJoin = "round";
  c.strokeStyle = "#4a443a"; c.lineWidth = 12; c.stroke(mapPath.p2d);
  c.strokeStyle = "#d2cbb9"; c.lineWidth = 2; c.stroke(mapPath.p2d);
  const at = (p) => {
    const f = p * n, i = Math.floor(f) % n, j = (i + 1) % n, t = f - Math.floor(f);
    return [xy[i][0] + (xy[j][0] - xy[i][0]) * t, xy[i][1] + (xy[j][1] - xy[i][1]) * t];
  };
  let me = null;
  cars.forEach((car) => {
    if (car[1]) { me = car; return; }
    const q = at(car[0]);
    c.globalAlpha = car[2] ? 0.35 : 1;
    c.fillStyle = "#fff8ec";
    c.beginPath(); c.arc(q[0], q[1], 6, 0, 6.2832); c.fill();
  });
  c.globalAlpha = 1;
  if (me) {
    const q = at(me[0]);
    c.fillStyle = "#ffd21f"; c.strokeStyle = "#000000"; c.lineWidth = 3;
    c.beginPath(); c.arc(q[0], q[1], 10, 0, 6.2832); c.fill(); c.stroke();
  }
}

// ---------- Cripto ----------
// íconos de activo (círculo del color del activo con su forma)
const ASSET_COLORS = { BTC: "#f7931a", ETH: "#3987e5", SOL: "#c77dff", LINK: "#22d3ee", AAVE: "#f472b6", BNB: "#f0b90b", USDC: "#2775ca" };
const FALLBACK_COLORS = ["#3987e5", "#34d399", "#c77dff", "#f7931a", "#22d3ee"];
const assetColor = (sym, i) => ASSET_COLORS[sym] || FALLBACK_COLORS[i % FALLBACK_COLORS.length];
const GLYPHS = {
  BTC: '<svg viewBox="0 0 32 32"><text x="16" y="24" text-anchor="middle" font-size="22" font-weight="800" font-family="Geist,sans-serif" fill="currentColor">B</text><rect x="12.5" y="2.5" width="2.4" height="5" fill="currentColor"/><rect x="17" y="2.5" width="2.4" height="5" fill="currentColor"/><rect x="12.5" y="24.5" width="2.4" height="5" fill="currentColor"/><rect x="17" y="24.5" width="2.4" height="5" fill="currentColor"/></svg>',
  ETH: '<svg viewBox="0 0 32 32" fill="currentColor"><polygon points="16,3 16,13.2 25.5,17.6" opacity=".75"/><polygon points="16,3 6.5,17.6 16,13.2"/><polygon points="16,29 16,20.6 25.5,19.7" opacity=".75"/><polygon points="16,29 6.5,19.7 16,20.6"/><polygon points="16,18.9 6.5,17.6 16,23.3 25.5,17.6" opacity=".4"/></svg>',
  SOL: '<svg viewBox="0 0 32 32" fill="currentColor"><polygon points="8.5,5.5 27.5,5.5 23.5,10 4.5,10"/><polygon points="4.5,14 23.5,14 27.5,18.5 8.5,18.5" opacity=".75"/><polygon points="8.5,22.5 27.5,22.5 23.5,27 4.5,27" opacity=".5"/></svg>',
  LINK: '<svg viewBox="0 0 32 32" fill="none"><polygon points="16,3 26.5,9.2 26.5,21.8 16,28 5.5,21.8 5.5,9.2" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/><polygon points="16,11.2 21,14.1 21,17.9 16,20.8 11,17.9 11,14.1" fill="currentColor"/></svg>',
  BNB: '<svg viewBox="0 0 32 32" fill="currentColor"><rect x="9.5" y="9.5" width="13" height="13" transform="rotate(45 16 16)"/><rect x="1.5" y="14" width="6" height="4" transform="rotate(45 4.5 16)" opacity=".55"/><rect x="24.5" y="14" width="6" height="4" transform="rotate(45 27.5 16)" opacity=".55"/></svg>',
};
const pctCell = (x) => (x == null ? '<span class="na">—</span>' : '<span class="' + tone(x) + '">' + (x >= 0 ? "+" : "−") + num(Math.abs(x), 1) + "%</span>");
const usdPrice = (x) => "US$ " + x.toLocaleString("es-AR", { minimumFractionDigits: x >= 1000 ? 0 : 2, maximumFractionDigits: x >= 1000 ? 0 : x < 10 ? 4 : 2 });
let inv = null;
render.investments = (d) => {
  inv = d;
  if (fin) renderFinance(); // la fila Inversiones de Finanzas
  renderNews();
  const rb = $("#c-refresh");
  rb.classList.toggle("busy", !!d.refreshing);
  $("span", rb).textContent = d.refreshing ? "Actualizando…" : "Actualizar";
  $("#c-refresh").hidden = !d.refreshable;
  if (d.configured === false) { $("#c-upd").textContent = "Conectá tus inversiones en config.json (ver README)"; return; }
  if (!d.assets) { $("#c-upd").textContent = d.error ? "La fuente no respondió" : ""; return; }
  $("#c-total").textContent = usd(d.total);
  const day = $("#c-day");
  day.textContent = "Hoy " + signed(d.ch24Pct) + " · " + (d.ch24 >= 0 ? "+" : "−") + usd(Math.abs(d.ch24));
  day.className = "c-day num " + (d.ch24 >= 0 ? "up" : "down");
  $("#c-inv").textContent = d.invested ? usd(d.invested) : "—";
  const pnl = d.total - (d.invested || 0), pe = $("#c-pnl");
  pe.textContent = d.invested ? (pnl >= 0 ? "+" : "−") + usd(Math.abs(pnl)) + " · " + signed((pnl / d.invested) * 100) : "—";
  pe.className = "num " + (pnl >= 0 ? "up" : "down");
  $("#c-fx-l").textContent = d.fx ? "En " + d.fx.currency : "";
  $("#c-ars").textContent = d.fx ? num(d.total * d.fx.rate) + " " + d.fx.currency : "";
  $(".pv").hidden = !(d.history && d.history.length > 1);
  $(".dca").hidden = !d.dca;
  renderDca(d.dca);
  pvControls();
  drawChart();
  $("#c-upd").textContent = d.error ? "Sin actualizar · la fuente no respondió" : ago(d.ts).replace("hace ", "");
  const held = d.assets;
  const dist = $("#va-dist");
  dist.textContent = "";
  held.forEach((a, i) => { const s = document.createElement("div"); s.style.width = a.alloc + "%"; s.style.background = assetColor(a.symbol, i); dist.appendChild(s); });
  const ol = $("#c-rows");
  ol.textContent = "";
  held.forEach((a, i) => {
    const li = document.createElement("li"), col = assetColor(a.symbol, i);
    li.innerHTML = '<div class="va-a"><span class="va-ic"></span><div><div class="va-sym"></div><small></small></div></div>' +
      '<div><div class="va-p"></div><small></small></div><div></div><div></div><div><div class="va-v"></div><small></small></div>';
    const ic = $(".va-ic", li);
    ic.style.background = col; ic.style.boxShadow = "0 2px 8px -2px " + col + "80";
    if (GLYPHS[a.symbol]) ic.innerHTML = GLYPHS[a.symbol]; else ic.textContent = a.symbol.slice(0, 1);
    const sym = $(".va-sym", li); sym.textContent = a.symbol; sym.style.color = col;
    const cells = li.children;
    $("small", cells[0]).textContent = num(a.alloc, 1) + "%";
    $(".va-p", li).textContent = a.price != null ? usdPrice(a.price) : "—";
    $("small", cells[1]).innerHTML = pctCell(a.ch24);
    cells[2].innerHTML = pctCell(a.ch7);
    cells[3].innerHTML = pctCell(a.ch30);
    $(".va-v", li).textContent = usd(a.value);
    $("small", cells[4]).innerHTML = pctCell(a.pnlPct);
    li.onclick = () => openDetail("asset", a.symbol);
    ol.appendChild(li);
  });
  if (dt) paintDetail();
};

// alerta del DCA (la manda la fuente según sus reglas): comprar x1, comprar x2 o vender
const DCA_SIG = { x1: ["Comprar x1", "s-x1"], x2: ["Comprar x2", "s-x2"], vender: ["Vender", "s-sell"] };
function renderDca(d) {
  if (!d) return;
  $("#dca-inv").textContent = usd(d.invested);
  $("#dca-inv-s").textContent = d.activations + " compras · " + d.weeks + " semanas";
  $("#dca-val").textContent = usd(d.value);
  const pnl = d.value - d.invested, vs = $("#dca-val-s");
  vs.textContent = signed((pnl / d.invested) * 100) + " · " + (pnl >= 0 ? "+" : "−") + usd(Math.abs(pnl));
  vs.className = "pl-s num " + (pnl >= 0 ? "up" : "down");
  const b = $("#dca-btc"), bs = $("#dca-btc-s");
  b.textContent = d.diffPct == null ? "—" : signed(d.diffPct);
  b.className = "pl-v num " + (d.diffPct >= 0 ? "up" : "down");
  bs.textContent = d.diffUSD == null ? "" : (d.diffUSD >= 0 ? "Diversificar sumó " : "Diversificar restó ") + usd(Math.abs(d.diffUSD));
  const p = d.plan;
  const sg = DCA_SIG[d.signal], badge = $("#dca-sub");
  badge.hidden = !sg;
  if (sg) { badge.textContent = sg[0]; badge.className = "dca-sig " + sg[1]; }
  fillAlloc($("#dca-alloc"), p);
}
// reparto de cada compra; con "each" suma lo que va a cada activo por compra
function fillAlloc(box, p, each) {
  box.textContent = "";
  (p ? p.allocations : []).forEach((a) => {
    const el = document.createElement("span");
    el.style.flex = a.pct + " 1 0";
    el.textContent = a.pct >= 8 ? a.symbol + " " + num(a.pct) + "%" + (each && a.pct >= 20 ? " · " + usd(p.amount * a.pct / 100) : "") : a.symbol;
    box.appendChild(el);
  });
}
// ---------- Gráfico del portafolio: Ganancia / Pérdida, Rendimiento y Valor ----------
// historia: [fecha, valor, invertido, precio BTC, precio ETH, % del día sin aportes]; las 3 últimas son opcionales
const PV_TABS = [["pnl", "Ganancia / Pérdida"], ["perf", "Rendimiento"], ["value", "Valor"]];
const PV_RANGES = [["1s", 7, "1S"], ["1m", 30, "1M"], ["3m", 90, "3M"], ["6m", 180, "6M"], ["1a", 365, "1A"], ["todo", 0, "Todo"]];
const POS = "#34d399", NEG = "#f87171", PV_L = 58; // PV_L: margen izquierdo de las etiquetas del eje
let pv = { tab: "pnl", range: "todo" };
const pvHist = () => (inv && inv.history) || [];
function pvRanges(h) { // solo los rangos más cortos que la historia, más Todo
  const span = h.length ? (Date.parse(h[h.length - 1][0]) - Date.parse(h[0][0])) / 864e5 : 0;
  return PV_RANGES.filter(([, d]) => !d || d < span);
}
function pvPoints(h, range) {
  const d = (PV_RANGES.find((r) => r[0] === range) || [])[1];
  if (!d || !h.length) return h;
  const cut = Date.parse(h[h.length - 1][0]) - d * 864e5;
  return h.filter((p) => Date.parse(p[0]) >= cut);
}
function pvSeries(tab, pts) { // [{ y, color, dash, width, sign, fill }]; la última es la principal
  if (tab === "pnl") return [{ y: pts.map((p) => (p[2] > 0 ? ((p[1] - p[2]) / p[2]) * 100 : null)), sign: true, fill: true }];
  if (tab === "value") {
    const up = pts[pts.length - 1][1] >= pts[0][1];
    return [{ y: pts.map((p) => p[2]), color: "#a3a3a3", dash: [4, 5], width: 1.5 }, { y: pts.map((p) => p[1]), color: up ? POS : NEG, fill: true }];
  }
  // Rendimiento: la cartera compone el % diario (sin aportes);
  // BTC y ETH, % desde su primer precio dentro del rango
  const base = (k) => (pts.find((p) => p[k]) || [])[k];
  const b = base(3), e = base(4);
  let g = 1;
  return [
    { y: pts.map((p) => (b && p[3] ? (p[3] / b - 1) * 100 : null)), color: ASSET_COLORS.BTC, dash: [6, 4], width: 1.5 },
    { y: pts.map((p) => (e && p[4] ? (p[4] / e - 1) * 100 : null)), color: ASSET_COLORS.ETH, dash: [2, 3], width: 1.5 },
    { y: pts.map((p, i) => { if (i > 0 && p[5] != null) g *= 1 + p[5] / 100; return (g - 1) * 100; }), sign: true },
  ];
}
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x))), m = x / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
function drawPV(cv, tab, range, sel, hist) { // hist: otra historia con el mismo formato (la del DCA)
  const pts = pvPoints(hist || pvHist(), range);
  if (pts.length < 2 || !cv.offsetParent) return;
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, H = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(H * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const S = pvSeries(tab, pts), vals = [].concat.apply([], S.map((s) => s.y)).filter((v) => v != null);
  if (tab !== "value") vals.push(0);
  let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  const pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  const n = pts.length, top = 6, bot = H - 24;
  const X = (i) => PV_L + (i / (n - 1)) * (w - PV_L - 4), Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
  // grilla horizontal y eje Y
  const step = niceStep((hi - lo) / 4);
  c.font = "500 12px Geist, sans-serif"; c.textAlign = "right"; c.fillStyle = "#737373"; c.lineWidth = 1;
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    const y = Math.round(Y(v)) + 0.5;
    c.strokeStyle = Math.abs(v) < step / 2 && tab !== "value" ? "rgba(255,255,255,.16)" : "rgba(255,255,255,.055)";
    c.beginPath(); c.moveTo(PV_L, y); c.lineTo(w, y); c.stroke();
    const t = tab === "value" ? (Math.abs(v) >= 1000 ? num(v / 1000, step >= 1000 ? 0 : 1) + " k" : num(v)) : num(v, step < 1 ? 1 : 0) + "%";
    c.fillText(t, PV_L - 8, y + 4);
  }
  // eje X: cuatro fechas
  c.textAlign = "center";
  [0, 1, 2, 3].forEach((k) => {
    const i = Math.round((k * (n - 1)) / 3);
    c.textAlign = k === 0 ? "left" : k === 3 ? "right" : "center";
    c.fillText(new Date(pts[i][0] + "T12:00").toLocaleDateString("es-AR", { day: "numeric", month: "short" }).replace(".", ""), X(i), H - 6);
  });
  // series: verde arriba del cero y rojo abajo cuando la serie es de signo
  const z = Math.min(1, Math.max(0, (Y(0) - top) / (bot - top)));
  const split = (a, b, ta, tb) => { const g = c.createLinearGradient(0, top, 0, bot); g.addColorStop(0, a); g.addColorStop(z, ta); g.addColorStop(z, tb); g.addColorStop(1, b); return g; };
  S.forEach((s) => {
    const idx = s.y.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0);
    if (idx.length < 2) return;
    const path = () => { c.beginPath(); smoothPath(c, idx.map((i) => [X(i), Y(s.y[i])])); };
    if (s.fill) {
      path();
      const base = s.sign ? Y(0) : bot;
      c.lineTo(X(idx[idx.length - 1]), base); c.lineTo(X(idx[0]), base); c.closePath();
      if (s.sign) c.fillStyle = split("rgba(52,211,153,.28)", "rgba(248,113,113,.28)", "rgba(52,211,153,0)", "rgba(248,113,113,0)");
      else { const g = c.createLinearGradient(0, top, 0, bot); g.addColorStop(0, s.color + "40"); g.addColorStop(1, s.color + "00"); c.fillStyle = g; }
      c.fill();
    }
    path();
    c.setLineDash(s.dash || []);
    c.strokeStyle = s.sign ? split(POS, NEG, POS, NEG) : s.color;
    c.lineWidth = s.width || 2.5; c.lineJoin = c.lineCap = "round";
    c.stroke();
    c.setLineDash([]);
  });
  if (sel != null) { // día marcado con el dedo
    const sx = Math.round(X(sel)) + 0.5;
    c.strokeStyle = "rgba(255,255,255,.3)"; c.lineWidth = 1;
    c.beginPath(); c.moveTo(sx, top); c.lineTo(sx, bot); c.stroke();
    S.forEach((s) => {
      const v = s.y[sel];
      if (v == null) return;
      c.fillStyle = s.sign ? (v >= 0 ? POS : NEG) : s.color; c.strokeStyle = "#141416"; c.lineWidth = 2;
      c.beginPath(); c.arc(X(sel), Y(v), 5, 0, 6.2832); c.fill(); c.stroke();
    });
  }
}
const PV_LEGEND = {
  perf: '<span style="--c:#ececef">Cartera</span><span class="dash" style="--c:#f7931a">BTC</span><span class="dot" style="--c:#3987e5">ETH</span>',
  value: '<span style="--c:#34d399">Valor</span><span class="dash" style="--c:#a3a3a3">Lo invertido</span>',
};
function pvControls() { // pestañas y rangos de la tarjeta; Rendimiento solo si la fuente manda BTC, ETH y el % diario
  const h = pvHist(), tabs = PV_TABS.filter(([k]) => k !== "perf" || (h.length && h[0].length >= 6)), ranges = pvRanges(h);
  if (!tabs.some((t) => t[0] === pv.tab)) pv.tab = "pnl";
  if (!ranges.some((r) => r[0] === pv.range)) pv.range = "todo";
  const mk = (box, list, cur, pick) => {
    box.textContent = "";
    list.forEach(([k, a, b]) => {
      const el = document.createElement("button");
      el.type = "button"; el.textContent = b || a; el.classList.toggle("on", k === cur);
      el.onclick = (e) => { e.stopPropagation(); pick(k); pvControls(); drawChart(); };
      box.appendChild(el);
    });
  };
  mk($("#pv-tabs"), tabs, pv.tab, (k) => { pv.tab = k; });
  mk($("#pv-ranges"), ranges, pv.range, (k) => { pv.range = k; });
  $("#pv-leg").innerHTML = PV_LEGEND[pv.tab] || "";
  // Rendimiento: cuánto le saca la cartera a BTC en el rango
  const note = $("#pv-note");
  note.textContent = "";
  if (pv.tab === "perf") {
    const pts = pvPoints(h, pv.range), S = pts.length > 1 ? pvSeries("perf", pts) : null;
    const btc = S && S[0].y[pts.length - 1], edge = S && btc != null ? S[2].y[pts.length - 1] - btc : null;
    if (edge != null) note.innerHTML = (edge >= 0 ? "Le gana a BTC por " : "Queda debajo de BTC por ") + '<b class="' + tone(edge) + '">' + num(Math.abs(edge), 1) + " pts</b>";
  }
}
function drawChart() { drawPV($("#c-chart"), pv.tab, pv.range); }

// ---------- Detalle: tocar un proyecto, el gráfico, un activo o el DCA ----------
let dt = null; // { kind, key, tab, sel, n }
function openDetail(kind, key, tab) { dt = { kind, key, tab, sel: null }; $("#dt").hidden = false; paintDetail(); }
function closeDetail() { dt = null; $("#dt").hidden = true; }
$("#dt-x").onclick = closeDetail;
$("#dt").onclick = (e) => { if (e.target.id === "dt") closeDetail(); };
$("#c-chart").onclick = () => openDetail("chart", null, pv.range);
$(".dca").onclick = () => openDetail("dca");
const pmUsd = (x) => (x >= 0 ? "+" : "−") + usd(Math.abs(x));
const tone = (x) => (x >= 0 ? "up" : "down");
const price = (x) => (x >= 100 ? usd(x) : "US$ " + num(x, x >= 1 ? 2 : 4));
const dayLabel = (x) => new Date(x.length === 10 ? x + "T12:00" : x).toLocaleDateString("es-AR", { day: "numeric", month: "short", year: "numeric" }).replace(".", "");
function paintDetail() {
  if (!dt) return;
  $("#dt-alloc").hidden = dt.kind !== "dca";
  $("#dt .dt-card").dataset.kind = dt.kind;
  dtKpis([]); dtTable("", []); dtChart(null);
  ({ fin: paintFin, chart: paintChart, asset: paintAsset, dca: paintDca, wx: paintWx })[dt.kind]();
}
// Clima: solo hoy y los 7 días que siguen.
function paintWx() {
  const w = wx && wx.week, days = (w && w.days) || [];
  if (!days.length) return closeDetail();
  const hoy = days[0], deg = (x) => (x != null ? x + "°" : "–");
  dtHead(w.name ? "Clima · " + w.name : "Clima", "", []);
  dtKpis([["Hoy", hoy.text || "–", "", "txt"], ["Máxima", deg(hoy.max)], ["Mínima", deg(hoy.min)],
    hoy.rain != null && ["Lluvia", hoy.rain + " %", hoy.mm ? hoy.mm + " mm" : ""]]);
  const rest = days.slice(1, 8);
  dtTable("wk", rest.map((x) => {
    const name = x.date ? new Date(x.date + "T12:00").toLocaleDateString("es-AR", { weekday: "long", day: "numeric" }) : "";
    return ["", name.charAt(0).toUpperCase() + name.slice(1), x.text || "", deg(x.min) + " / " + deg(x.max),
      x.rain != null ? x.rain + " %" + (x.mm ? " · " + x.mm + " mm" : "") : ""];
  }));
  $$("#dt-er li").forEach((li, i) => li.insertAdjacentHTML("afterbegin", wxSvg(rest[i], true)));
}
function dtHead(title, sub, tabs) { // tabs: [[clave, texto]]; si la elegida no está, queda la primera
  $("#dt-h").textContent = title;
  $("#dt-sub").textContent = sub || "";
  if (tabs.length && !tabs.some((t) => t[0] === dt.tab)) dt.tab = tabs[0][0];
  const box = $("#dt-seg");
  box.textContent = "";
  box.hidden = tabs.length < 2;
  tabs.forEach(([k, label]) => {
    const b = document.createElement("button");
    b.type = "button"; b.setAttribute("role", "tab"); b.textContent = label;
    b.classList.toggle("on", k === dt.tab);
    b.onclick = () => { dt.tab = k; dt.sel = null; paintDetail(); };
    box.appendChild(b);
  });
}
function dtKpis(list) { // [etiqueta, valor, debajo, "up"|"down"]; los false no se muestran
  const box = $("#dt-kpis"), items = list.filter(Boolean);
  box.textContent = "";
  box.hidden = !items.length;
  items.forEach(([l, v, s, cls]) => {
    const el = document.createElement("div");
    el.className = "pl";
    el.innerHTML = '<span class="pl-l"></span><span class="pl-v num"></span><span class="pl-s num"></span>';
    $(".pl-l", el).textContent = l;
    $(".pl-v", el).textContent = v;
    if (cls) $(".pl-v", el).classList.add(cls);
    $(".pl-s", el).textContent = s || "";
    box.appendChild(el);
  });
}
function dtChart(draw, legend) {
  $("#dt-graph").hidden = !draw;
  $("#dt-leg").innerHTML = legend || "";
  if (draw) draw($("#dt-chart"));
}
function dtTable(kind, rows) { // filas: [clase, celda, celda...]
  const ol = $("#dt-er");
  ol.className = "dt-er " + kind;
  ol.textContent = "";
  ol.hidden = !rows.length;
  rows.forEach(([cls, ...cells]) => {
    const li = document.createElement("li");
    li.className = cls;
    cells.forEach((c) => { const s = document.createElement("span"); s.textContent = c; li.appendChild(s); });
    ol.appendChild(li);
  });
}
function paintFin() {
  const p = fin && fin.projects && fin.projects.find((x) => x.name === dt.key);
  if (!p) return closeDetail();
  const sm = selMonth(), thisMonth = sm === curMonth(); // el mes que se ve en Finanzas
  dtHead(p.name, "", [["month", "Resultados " + (thisMonth ? "del mes" : monthName(sm))], ["year", "Resultados " + finYear], ["flow", "Flujo " + finYear]]);
  if (dt.tab === "flow") return paintFlow(p);
  // estado de resultados: cada sección con sus conceptos (si la fuente los manda) y su total
  const cur = fin.currency, t = dt.tab === "year" ? pyear(p, finYear) : pmonth(p, sm);
  if (!t) return dtTable("er", [["sec", "Sin movimientos " + (dt.tab === "year" ? "en " + finYear : thisMonth ? "este mes" : "en " + monthName(sm))]]);
  const inc = t.income || 0, lines = t.lines || [], rows = [];
  const pct = (x) => (inc ? num((Math.abs(x) / inc) * 100) + " %" : "");
  // un mes pasado de una fuente que solo manda el flujo no trae fijos ni variables: una sola fila de gastos
  const secs = t.fixed != null || t.variable != null ? [["income", "Ingresos", 1], ["variable", "Costos variables", -1], ["fixed", "Costos fijos", -1]] : [["income", "Ingresos", 1], ["expenses", "Gastos", -1]];
  secs.forEach(([k, label, sign]) => {
    if (k === "fixed") rows.push(["mc", "Margen de contribución", money(inc - (t.variable || 0), cur), pct(inc - (t.variable || 0))]);
    const total = (t[k] || 0) * sign;
    let ls = lines.filter((l) => l.type === k).sort((a, b) => b.amount - a.amount);
    // ponytail: más de 6 conceptos se resumen en "Otros" para que entre sin scroll
    if (ls.length > 6) ls = ls.slice(0, 5).concat({ name: "Otros", amount: ls.slice(5).reduce((a, l) => a + l.amount, 0) });
    if (!ls.length) return rows.push(["tot", label, money(total, cur), pct(total)]);
    rows.push(["sec", label]);
    ls.forEach((l) => rows.push(["ln", l.name, money(l.amount * sign, cur), pct(l.amount)]));
    rows.push(["tot", "Total " + label.toLowerCase(), money(total, cur), pct(total)]);
  });
  const res = inc - tot(t).exp;
  rows.push(["res " + tone(res), "Resultado", money(res, cur), inc ? "Margen " + num((res / inc) * 100) + " %" : ""]);
  dtTable("er", rows);
}
function paintFlow(p) { // flujo de fondos del proyecto en el año elegido, mes a mes, con lo acumulado
  const cur = fin.currency, ms = (p.months || []).filter((m) => m.month.startsWith(finYear + "-"));
  if (!ms.length) return dtTable("fl", [["sec", "Sin movimientos en " + finYear]]);
  let acc = 0, ti = 0, te = 0;
  const rows = [["head", "Mes", "Ingresos", "Egresos", "Neto", "Acumulado"]];
  ms.forEach((m) => {
    acc += m.income - m.expenses; ti += m.income; te += m.expenses;
    rows.push(["", new Date(m.month + "-15T12:00").toLocaleDateString("es-AR", { month: "short", year: "2-digit" }).replace(".", ""),
      moneyShort(m.income, cur), moneyShort(-m.expenses, cur), moneyShort(m.income - m.expenses, cur), moneyShort(acc, cur)]);
  });
  rows.push(["tot", "Total", moneyShort(ti, cur), moneyShort(-te, cur), moneyShort(ti - te, cur), ""]);
  dtTable("fl", rows);
  dtChart((cv) => drawFinance(cv, { months: ms, opening: 0, balLabel: "Acumulado" }, dt.sel),
    '<span style="--c:#34d399">Ingresos</span><span style="--c:#f87171">Gastos</span><span style="--c:#58b4f5">Acumulado</span>');
}
function paintChart() {
  const h = pvHist();
  if (h.length < 2) return closeDetail();
  dtHead((PV_TABS.find((t) => t[0] === pv.tab) || PV_TABS[0])[1], "", pvRanges(h).map(([k, , l]) => [k, l]));
  const pts = pvPoints(h, dt.tab), i = dt.sel == null ? pts.length - 1 : Math.min(dt.sel, pts.length - 1), [day, v, iv] = pts[i];
  dt.n = pts.length;
  if (pv.tab === "perf") {
    const [b, e, cart] = pvSeries("perf", pts).map((s) => s.y[i]);
    dtKpis([
      ["Cartera", signed(cart), dayLabel(day), tone(cart)],
      b != null && ["BTC", signed(b), "", tone(b)],
      e != null && ["ETH", signed(e), "", tone(e)],
      b != null && ["Contra BTC", (cart - b >= 0 ? "+" : "−") + num(Math.abs(cart - b), 1) + " pts", "", tone(cart - b)],
    ]);
  } else {
    const first = pts[0], last = pts[pts.length - 1], gain = last[1] - first[1] - (last[2] - first[2]);
    dtKpis([
      ["Valor", usd(v), dayLabel(day)],
      ["Invertido", usd(iv)],
      ["Resultado", pmUsd(v - iv), iv ? signed(((v - iv) / iv) * 100) : "", tone(v - iv)],
      ["Ganancia del período", pmUsd(gain), "Aportaste " + usd(last[2] - first[2]), tone(gain)],
    ]);
  }
  dtChart((cv) => drawPV(cv, pv.tab, dt.tab, i), PV_LEGEND[pv.tab] || "");
}
// tocar o arrastrar sobre el gráfico marca ese día (misma escala X que drawPV)
$("#dt-chart").addEventListener("pointermove", dtScrub);
$("#dt-chart").addEventListener("pointerdown", dtScrub);
["pointerup", "pointerleave", "pointercancel"].forEach((ev) => $("#dt-chart").addEventListener(ev, () => {
  if (dt && dt.kind === "fin" && dt.sel != null) { dt.sel = null; paintDetail(); }
}));
function dtScrub(e) {
  if (dt && dt.kind === "fin" && dt.tab === "flow") { dt.sel = finIndex(e); return paintDetail(); }
  if (!dt || dt.kind !== "chart" || dt.n < 2) return;
  const i = Math.round(((e.offsetX - PV_L) / (e.currentTarget.clientWidth - PV_L - 4)) * (dt.n - 1));
  dt.sel = Math.max(0, Math.min(dt.n - 1, i));
  paintChart();
}
function paintAsset() {
  const a = inv && inv.assets && inv.assets.find((x) => x.symbol === dt.key);
  if (!a) return closeDetail();
  const invested = a.invested != null ? a.invested : a.pnl != null ? a.value - a.pnl : null;
  const be = a.breakEven != null ? a.breakEven : invested != null && a.qty ? invested / a.qty : null;
  const plan = inv.dca && inv.dca.plan, part = plan && plan.allocations.find((x) => x.symbol === a.symbol);
  dtHead(a.symbol, a.name || "", []);
  dtKpis([
    ["Valor", usd(a.value), num(a.qty, a.qty < 1 ? 4 : 2) + " " + a.symbol + " · " + num(a.alloc) + " % del portafolio"],
    a.price != null && ["Precio", price(a.price), a.ch24 == null ? "" : "Hoy " + signed(a.ch24)],
    be != null && ["Compra promedio", price(be)],
    invested != null && ["Invertido", usd(invested)],
    a.pnlPct != null && ["Resultado", signed(a.pnlPct), a.pnl == null ? "" : pmUsd(a.pnl), tone(a.pnlPct)],
    a.ch7 != null && ["7 días", signed(a.ch7), "", tone(a.ch7)],
    a.ch30 != null && ["30 días", signed(a.ch30), "", tone(a.ch30)],
    part && ["En cada compra DCA", usd((plan.amount * part.pct) / 100), num(part.pct) + " % de " + usd(plan.amount)],
  ]);
}
function paintDca() {
  const d = inv && inv.dca;
  if (!d) return closeDetail();
  const p = d.plan, pnl = d.value - d.invested, h = d.history || [];
  // el mismo gráfico del portafolio con la historia del DCA; Rendimiento solo si trae BTC y el % diario
  const tabs = h.length > 1 ? PV_TABS.filter(([k]) => k !== "perf" || h[0].length >= 6) : [];
  dtHead("DCA", DCA_SIG[d.signal] ? DCA_SIG[d.signal][0] : "", tabs);
  let leg = (PV_LEGEND[dt.tab] || "").replace("Cartera", "DCA");
  if (!h.some((x) => x[4] != null)) leg = leg.replace(/<span class="dot"[^>]*>ETH<\/span>/, "");
  if (tabs.length) dtChart((cv) => drawPV(cv, dt.tab, "todo", null, h), leg);
  dtKpis([
    ["Aportado", usd(d.invested), d.activations + " compras · " + d.weeks + " semanas"],
    ["Vale hoy", usd(d.value)],
    ["Resultado", pmUsd(pnl), d.invested ? signed((pnl / d.invested) * 100) : "", tone(pnl)],
    d.diffPct != null && ["Contra solo BTC", signed(d.diffPct), d.btcOnly != null ? "Solo BTC valdría " + usd(d.btcOnly) : "", tone(d.diffPct)],
    d.avgWeekly != null && ["Promedio por semana", usd(d.avgWeekly)],
    d.lastDate && ["Última compra", dayLabel(d.lastDate).replace(/ de \d{4}$/, "")],
  ]);
  fillAlloc($("#dt-alloc"), p, true);
  $("#dt-alloc").hidden = !p;
}

// ---------- Deploys ----------
function plainRow() {
  const li = document.createElement("li");
  li.innerHTML = '<span class="slot"><span class="plate"></span></span><div class="s-txt"><div class="s-title"></div><div class="s-meta"></div></div>' +
    '<span class="act" hidden><b class="num"></b><span class="num"></span></span>';
  return li;
}
const RUN = { success: ["OK", "st-go"], failure: ["Falló", "st-box"], cancelled: ["Cancel", "st-idle"], skipped: ["Salteado", "st-idle"], timed_out: ["Venció", "st-box"] };
const runPlate = (r) => r.status === "in_progress" ? ["Corre", "st-wait"] : r.status !== "completed" ? ["En cola", "st-idle"]
  : RUN[r.conclusion] || ["Listo", "st-idle"];
const CI_ST = { busy: "Corriendo", online: "Libre", offline: "Runner apagado" };
function runRows(ol, n, runs, title) {
  for (const li of Array.from(ol.children).slice(n)) li.remove();
  slots(ol, n, plainRow).forEach((li, i) => {
    const r = runs[i];
    li.classList.toggle("empty", !r);
    if (!r) return;
    const st = runPlate(r);
    setPlate($(".plate", li), st[0], st[1]);
    $(".s-title", li).textContent = r[title];
    $(".s-meta", li).textContent = [r.workflow, r.branch, ago(r.ts)].filter(Boolean).join(" · ");
  });
}
render.deploys = (d) => {
  // con la cola del CI de la PC (runner propio), las corridas dejan lugar: 5 + 3 filas
  const ci = d.ci;
  $("#ci-h").hidden = $("#d-ci").hidden = !ci;
  runRows($("#d-runs"), ci ? 5 : 8, d.runs, "repo");
  if (ci) {
    const q = ci.queue || [];
    $("#ci-st").textContent = [CI_ST[ci.state], q.length ? q.length + " sin terminar" : "nada en cola"].filter(Boolean).join(" · ");
    $("#ci-st").className = "bh-sub ci-" + ci.state; // apagado en rojo: con el runner apagado no corre nada
    runRows($("#d-ci"), 3, q, "title");
  }
  const v = d.vps || {};
  $("#vps-now").textContent = v.usersNow != null ? v.usersNow : "—";
  $("#vps-day").textContent = v.usersDay != null ? v.usersDay : "—";
  $("#vps-cpu").textContent = v.load != null ? v.load + "%" : "—";
  $("#vps-ram").textContent = v.ram != null ? v.ram + "%" : "—";
  $("#vps-upd").textContent = v.error ? "El VPS no respondió" : v.ts ? "VPS · " + ago(v.ts) : "";
  const list = (v.apps || []).map((a) => ({ name: a.name, up: a.up, dep: a.deploying, act: a.active, meta: [a.host, a.uptime].filter(Boolean).join(" · ") }))
    .concat(d.servers.map((s) => ({ name: s.name, up: s.up, meta: [s.host, s.ms != null ? s.ms + " ms" : "sin respuesta"].join(" · ") })));
  slots($("#d-srv"), 11, plainRow).forEach((li, i) => {
    const s = list[i];
    li.classList.toggle("empty", !s);
    if (!s) return;
    const st = s.dep ? ["Deployando", "st-call"] : s.up == null ? ["Sin dato", "st-idle"] : s.up ? ["Arriba", "st-go"] : ["Caído", "st-box"];
    setPlate($(".plate", li), st[0], st[1]);
    $(".s-title", li).textContent = s.name;
    $(".s-meta", li).textContent = s.meta;
    // medidor de usuarios activos (las apps que lo publican) o visitas (sitio estático)
    const act = $(".act", li), a = s.act;
    act.hidden = !a;
    if (a) {
      $("b", act).textContent = a.now != null ? a.now : "—";
      act.classList.toggle("live", a.now > 0);
      $("span", act).textContent = "Ahora" + (a.day != null ? " · " + a.day + " Hoy" : "");
    }
  });
};


// ---------- Buscar y poner música: YouTube arranca solo; Spotify abre su ventana ----------
let recent = JSON.parse(localStorage.getItem("recent") || "[]");
function paintRecent() {
  const box = $("#ms-recent");
  box.textContent = "";
  recent.forEach((q) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = q;
    b.onclick = () => { $("#mq").value = q; playSearch(); };
    box.appendChild(b);
  });
}
function playSearch() {
  const q = $("#mq").value.trim();
  if (!q) { $("#mq").focus(); return; }
  cmd("music", "play", { source: "youtube", q });
  toast("Poniendo en YouTube: " + q, false);
  recent = [q].concat(recent.filter((x) => x.toLowerCase() !== q.toLowerCase())).slice(0, 5);
  localStorage.setItem("recent", JSON.stringify(recent));
  $("#mq").value = "";
  $("#mq").blur();
  paintRecent();
}
$("#msearch").onsubmit = (e) => { e.preventDefault(); playSearch(); };
paintRecent();

// Ventana de Spotify: tus playlists y el buscador; tocás algo y suena en la PC.
let spView = "lists";
const spLists = { lists: null, search: null };
function spShow(view) {
  spView = view;
  $$("[data-sp]").forEach((b) => b.classList.toggle("on", b.dataset.sp === view));
  spPaint();
}
function spPaint() {
  const d = spLists[spView], list = $("#sp-list"), msg = $("#sp-msg");
  list.textContent = "";
  msg.hidden = true;
  if (d && d.login) {
    msg.hidden = false;
    msg.innerHTML = "Para ver tus playlists, Spotify pide un permiso más.<br>";
    const b = document.createElement("button");
    b.textContent = "Conectar en la PC";
    b.onclick = () => cmd("spotify", "login");
    msg.appendChild(b);
    return;
  }
  if (!d || d.error || !d.items.length) {
    msg.hidden = false;
    msg.textContent = !d ? "Cargando…" : d.error ? "Spotify no respondió: " + d.error
      : spView === "search" ? (d.q ? "No encontré nada para " + d.q : "Escribí arriba qué querés escuchar") : "No tenés playlists";
    return;
  }
  d.items.forEach((it) => {
    const li = document.createElement("li");
    li.innerHTML = '<span class="noimg"></span><div class="sp-t"><div class="sp-n"></div><div class="sp-s"></div></div>';
    if (it.img) { const im = document.createElement("img"); im.src = it.img; im.alt = ""; li.replaceChild(im, li.firstChild); }
    $(".sp-n", li).textContent = it.name;
    $(".sp-s", li).textContent = it.sub;
    li.onclick = () => { cmd("spotify", "play", it); toast("Spotify: " + it.name, false); closeSpotify(); };
    list.appendChild(li);
  });
}
render.spotify = (d) => { spLists[d.mode === "search" ? "search" : "lists"] = d; if (d.mode === spView || d.login) spPaint(); };
function openSpotify() {
  $("#sp").hidden = false;
  spShow("lists");
  cmd("spotify", "lists");
}
function closeSpotify() { $("#sp").hidden = true; $("#sp-q").blur(); }
$("#open-sp").onclick = openSpotify;
$("#sp-x").onclick = closeSpotify;
$$("[data-sp]").forEach((b) => { b.onclick = () => spShow(b.dataset.sp); });
$("#sp-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("#sp-q").value.trim();
  if (!q) return;
  spLists.search = null;
  spShow("search");
  cmd("spotify", "search", { q });
  $("#sp-q").blur();
};

// ---------- Escribirle o dictarle a una sesión de Claude ----------
// Lo que mandes, Claude lo toma como tu próximo pedido (con los permisos de esa sesión).
function updateSay() {
  const s = sessions.find((x) => x.id === openId), hint = $("#say-hint"), row = hint.parentNode;
  $("#say").classList.toggle("off", !s);
  $("#say-done").hidden = !s || s.state !== "responde";
  row.classList.toggle("call", !!s && s.state === "responde");
  hint.textContent = !s ? "Tocá una sesión para escribirle"
    : s.state === "responde" ? "Claude te está esperando: lo que mandes sigue la conversación"
    : s.state === "esperando" ? "Terminó mientras estabas en la PC: le llega en su próximo turno"
    : "Le llega apenas termine lo que está haciendo" + (s.queued ? " · " + s.queued + " en cola" : "");
}
// Un solo botón redondo: micrófono si el campo está vacío, enviar si hay texto.
const sayQ = $("#say-q");
function paintSay() { $("#say").classList.toggle("has-text", !!sayQ.value.trim()); }
function sendSay() {
  const text = sayQ.value.trim();
  if (!text || !openId) return;
  cmd("claude", "send", { id: openId, text });
  const s = sessions.find((x) => x.id === openId);
  if (s && s.state === "responde") toast("Enviado a Claude", false);
  sayQ.value = "";
  sayQ.blur();
  paintSay();
}
function listening(on) {
  $("#mic").classList.toggle("on", on);
  sayQ.placeholder = on ? "Te escucho…" : "Tocá el micrófono y hablale a Claude";
}
sayQ.oninput = paintSay;
$("#say").onsubmit = (e) => { e.preventDefault(); sendSay(); };
$("#say-done").onclick = () => cmd("claude", "release", { id: openId });

window.onDictado = (text, err) => {
  if (!$("#an").hidden) return anDictado(text, err); // con el chat del analista abierto, el dictado va ahí
  listening(false);
  if (!text) { if (err) toast(err === "sin-voz" ? "La tablet no tiene el dictado de Google instalado" : "No te escuché, probá de nuevo", false); return; }
  sayQ.value = (sayQ.value + " " + text).trim();
  paintSay();
};
function dictar() { // true si arrancó; el texto vuelve por window.onDictado
  if (window.Cabina && window.Cabina.dictar) { window.Cabina.dictar(); return true; }
  if (window.Cabina) { toast("Actualizá Cabina para dictar: abrí el link del mail en la tablet", false); return false; }
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R) { toast("Este navegador no puede dictar", false); return false; }
  const r = new R();
  r.lang = "es-AR";
  r.onresult = (e) => window.onDictado(e.results[0][0].transcript);
  r.onerror = () => window.onDictado(null, "error");
  r.start();
  return true;
}
$("#mic").onclick = () => {
  if (sayQ.value.trim()) { sendSay(); return; }
  if (dictar()) listening(true);
};
updateSay();

// ---------- Analista: chat con el agente de inversiones (botón debajo de Activos) ----------
let an = null, anKey = "", anStick = false;
const escHtml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
// Markdown mínimo y seguro (esta pantalla aprueba permisos de Claude Code): se escapa todo antes de armar
// títulos, listas, tablas, negrita y código; los links quedan como texto.
function md(src) {
  const inl = (s) => escHtml(s.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
  const out = [];
  let list = null, rows = null;
  const closeList = () => { if (list) out.push("<ul>" + list.join("") + "</ul>"); list = null; };
  const closeTable = () => { if (rows) out.push('<div class="an-tw"><table>' + rows.join("") + "</table></div>"); rows = null; };
  String(src || "").split("\n").forEach((ln) => {
    const t = ln.trim(), isRow = /^\|.*\|$/.test(t), li = !isRow && t.match(/^(?:[-*•]|\d+[.)])\s+(.*)/);
    if (!isRow) closeTable();
    if (!li) closeList();
    if (isRow) {
      if (/^\|[\s:|-]+\|$/.test(t)) return; // la línea que separa el encabezado
      const tag = rows ? "td" : "th";
      (rows = rows || []).push("<tr>" + t.slice(1, -1).split("|").map((c) => "<" + tag + ">" + inl(c.trim()) + "</" + tag + ">").join("") + "</tr>");
    } else if (li) (list = list || []).push("<li>" + inl(li[1]) + "</li>");
    else if (/^#{1,6}\s/.test(t)) out.push("<h4>" + inl(t.replace(/^#+\s+/, "")) + "</h4>");
    else if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) out.push("<hr>");
    else if (t) out.push("<p>" + inl(t) + "</p>");
  });
  closeTable(); closeList();
  return out.join("");
}
function anBubble(role, html) {
  const el = document.createElement("div");
  el.className = "an-msg " + (role === "user" ? "me" : "ai");
  el.innerHTML = html;
  return el;
}
function paintAnalyst() {
  if ($("#an").hidden) return;
  const d = an || {}, log = $("#an-log"), msgs = d.messages || [];
  const stick = anStick || log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  const key = msgs.length + "|" + (msgs.length ? msgs[msgs.length - 1].content.length : 0);
  if (key !== anKey) { // el historial se rearma solo cuando cambia; mientras responde, se actualiza la última burbuja
    anKey = key;
    log.textContent = "";
    if (!msgs.length && !d.busy) log.innerHTML = '<p class="an-empty">Preguntale lo que quieras de tu portafolio.</p>';
    msgs.forEach((m) => log.appendChild(anBubble(m.role, m.role === "user" ? escHtml(m.content).replace(/\n/g, "<br>") : md(m.content))));
    log.appendChild(anBubble("ai", "")).id = "an-live";
  }
  const live = $("#an-live");
  live.hidden = !d.busy;
  live.innerHTML = d.busy ? (d.live ? md(d.live) : '<span class="an-dots">…</span>') : "";
  const st = $("#an-st");
  st.textContent = d.busy ? d.status || "Pensando…" : d.error || "";
  st.classList.toggle("down", !d.busy && !!d.error);
  $("#an-form").classList.toggle("off", !!d.busy);
  if (stick) log.scrollTop = log.scrollHeight;
  anStick = false;
}
render.analyst = (d) => { an = d; $("#an-open").hidden = !d.configured; paintAnalyst(); };
const anQ = $("#an-q");
const paintAnQ = () => $("#an-form").classList.toggle("has-text", !!anQ.value.trim());
anQ.oninput = paintAnQ;
$("#an-open").onclick = () => { anKey = ""; anStick = true; $("#an").hidden = false; cmd("analyst", "open"); paintAnalyst(); };
$("#an-x").onclick = () => { $("#an").hidden = true; anQ.blur(); };
// un solo botón, como en la pestaña Claude: micrófono con el campo vacío, enviar con texto
$("#an-form").onsubmit = (e) => {
  e.preventDefault();
  const q = anQ.value.trim();
  if (an && an.busy) return;
  if (!q) { if (dictar()) $("#an-mic").classList.add("on"); return; }
  cmd("analyst", "ask", { text: q });
  anQ.value = ""; anQ.blur(); paintAnQ(); anStick = true;
};
// ---------- Novedades en inversiones: el informe de cada semana ("news" de la fuente, lo último primero) ----------
let nvWeek = null, nvFull = false; // nvFull: resumen completo desplegado
const shortDay = (x) => dayLabel(x).replace(/ de \d{4}$/, "");
function renderNews() {
  const last = ((inv && inv.news) || [])[0], b = $("#nv-open");
  b.hidden = !last;
  if (!last) return;
  $("#nv-btn").textContent = "Novedades · " + last.level;
  b.dataset.tone = last.tone;
  // ventana emergente: se abre sola una vez por informe nuevo, al mirar Inversiones
  if (tab === "inversiones" && !qs.get("demo") && localStorage.getItem("nvSeen") !== last.week) openNews();
  else if (!$("#nv").hidden) paintNews();
}
function openNews() {
  const last = ((inv && inv.news) || [])[0];
  if (!last) return;
  nvWeek = last.week; nvFull = false;
  localStorage.setItem("nvSeen", last.week);
  $("#nv").hidden = false;
  paintNews();
}
function paintNews() {
  const list = (inv && inv.news) || [], n = list.find((x) => x.week === nvWeek) || list[0];
  if (!n) { $("#nv").hidden = true; return; }
  const seg = $("#nv-seg");
  seg.textContent = "";
  seg.hidden = list.length < 2;
  list.forEach((x) => {
    const bt = document.createElement("button");
    bt.type = "button"; bt.setAttribute("role", "tab"); bt.textContent = shortDay(x.week);
    bt.classList.toggle("on", x === n);
    bt.onclick = () => { nvWeek = x.week; nvFull = false; paintNews(); };
    seg.appendChild(bt);
  });
  $("#nv-hero").dataset.tone = n.tone || "neutral";
  $("#nv-lvl").textContent = [n.level, "semana del " + shortDay(n.week)].filter(Boolean).join(" · ");
  $("#nv-t").textContent = n.title || "";
  const tags = $("#nv-tags");
  tags.textContent = "";
  (n.tags || []).forEach((t) => { const s = document.createElement("span"); s.textContent = t; tags.appendChild(s); });
  // primero las frases clave; "Leer más" despliega el resumen completo
  const pts = n.points || [], full = nvFull || !pts.length;
  $("#nv-body").innerHTML = md(full ? n.summary : pts.map((p) => "- " + p).join("\n"));
  $("#nv .nv-card").classList.toggle("full", full);
  $("#nv-more").hidden = !pts.length || !n.summary;
  $("#nv-more").textContent = full ? "Ver menos" : "Leer más";
}
$("#nv-more").onclick = () => { nvFull = !nvFull; paintNews(); };
$("#nv-open").onclick = openNews;
$("#nv-x").onclick = () => { $("#nv").hidden = true; };
$("#nv").onclick = (e) => { if (e.target.id === "nv") $("#nv").hidden = true; };
function anDictado(text, err) {
  $("#an-mic").classList.remove("on");
  if (!text) { if (err) toast(err === "sin-voz" ? "La tablet no tiene el dictado de Google instalado" : "No te escuché, probá de nuevo", false); return; }
  anQ.value = (anQ.value + " " + text).trim();
  paintAnQ();
}

// ---------- Anuncios de YouTube: botón para saltarlo (la extensión de Brave hace el clic) ----------
render.yt = (d) => {
  $$("[data-music]").forEach((el) => {
    $(".m-ad", el).hidden = !d.ad;
    $(".yt-skip", el).disabled = !d.skippable;
    $(".m-ad-t", el).textContent = d.skippable ? "Anuncio de YouTube" : "Anuncio · todavía no se puede saltar";
  });
};
$$(".yt-skip").forEach((b) => { b.onclick = () => { cmd("music", "skip"); b.disabled = true; }; });

$("#c-refresh").onclick = () => { cmd("investments", "refresh"); $("#c-refresh").classList.add("busy"); $("#c-refresh span").textContent = "Actualizando…"; };

// ---------- Finanzas: estado de resultados por proyecto y flujo de fondos ----------
let fin = null, finPeriod = "month", finYear = new Date().getFullYear(), finMonth = null; // finMonth null = el mes en curso
// años con datos (la fuente puede mandar "years" por proyecto; sin eso, solo el actual) y lo de un proyecto en un año
const curYear = () => +String(fin.period || new Date().getFullYear()).slice(0, 4);
const curMonth = () => String(fin.period || new Date().toISOString().slice(0, 7));
const selMonth = () => finMonth || curMonth();
const MES = ["Ene", "Feb", "Mar", "Abr", "May", "Jun", "Jul", "Ago", "Sep", "Oct", "Nov", "Dic"];
const monthName = (m) => MES[+m.slice(5) - 1] + " " + m.slice(0, 4);
// meses que se pueden ver: del primero del flujo al actual
function finMonths() {
  const cm = curMonth(), ms = new Set([cm]);
  (fin.months || []).forEach((m) => { if (m.month < cm) ms.add(m.month); });
  return [...ms].sort();
}
// lo de un proyecto en un mes: el actual viene en "month"; los otros salen de su flujo (null si no movió nada)
function pmonth(p, m) {
  if (m === curMonth()) return p.month;
  const x = (p.months || []).find((y) => y.month === m);
  return x && (x.income || x.expenses) ? x : null;
}
function finYears() {
  const ys = new Set([curYear()]);
  (fin.projects || []).forEach((p) => Object.keys(p.years || {}).forEach((y) => ys.add(+y)));
  return [...ys].sort((a, b) => a - b);
}
const pyear = (p, y) => (p.years && y in p.years ? p.years[y] : y === curYear() ? p.year : null);
// el flujo del año elegido: enero a diciembre (el actual, hasta hoy), con el saldo que trae de antes
function finView() {
  const y = String(finYear), last = String(fin.period || "9999");
  let opening = fin.opening || 0;
  const by = {}, months = [];
  (fin.months || []).forEach((m) => { if (m.month < y) opening += m.income - m.expenses; else if (m.month.startsWith(y + "-")) by[m.month] = m; });
  for (let i = 1; i <= 12; i++) {
    const k = y + "-" + String(i).padStart(2, "0");
    if (k > last) break;
    months.push(by[k] || { month: k, income: 0, expenses: 0 });
  }
  return { months, opening };
}
function setFin(period, year = finYear) {
  finPeriod = period; finYear = year; // viendo un mes, el año es el de ese mes (lo pone renderFinance)
  $$("[data-fp]").forEach((x) => x.classList.toggle("on", x.dataset.fp === period));
  renderFinance();
}
// ‹ › o deslizar: un mes o un año más o menos, según lo que se esté viendo
function moveFin(step) {
  if (finPeriod === "month") {
    const ms = finMonths(), m = ms[ms.indexOf(selMonth()) + step];
    if (m) { finMonth = m === curMonth() ? null : m; renderFinance(); }
  } else {
    const ys = finYears(), y = ys[ys.indexOf(finYear) + step];
    if (y != null) setFin("year", y);
  }
}
const money = (x, cur) => (x < 0 ? "−" : "") + (cur === "USD" ? "US$ " : "$ ") + num(Math.abs(x));
function moneyShort(x, cur) {
  const a = Math.abs(x), sym = cur === "USD" ? "US$ " : "$ ";
  const t = a >= 1e6 ? num(a / 1e6, 2) + " M" : num(a);
  return (x < 0 ? "−" : "") + sym + t;
}
const tot = (t) => (t ? { inc: t.income || 0, exp: t.expenses != null ? t.expenses : (t.fixed || 0) + (t.variable || 0) } : null);
// lo que valen hoy las inversiones (no la ganancia), en la moneda de Finanzas; null si no hay cómo pasarlo
function invToday(cur) {
  if (!inv || inv.total == null) return null;
  if (cur === "USD") return inv.total;
  return inv.fx && inv.fx.currency === cur ? inv.total * inv.fx.rate : null;
}
function finRow() {
  const li = document.createElement("li");
  li.innerHTML = '<div><div class="fz-n"></div><small></small></div><span></span><span></span><div><b></b><small></small></div>';
  return li;
}
// la fila Inversiones de Finanzas: largo plazo, con los datos de la pestaña Inversiones
function invRow() {
  const li = finRow(), [a, val, put, res] = li.children, g = inv.total - (inv.invested || 0), plan = inv.dca && inv.dca.plan;
  $(".fz-n", a).textContent = "Inversiones";
  $("small", a).textContent = plan ? "Plan " + usd(plan.amount) + "/sem." : finPeriod !== "month" ? "Suma al año su valor de hoy" : "Largo plazo · no suma al mes";
  val.innerHTML = usd(inv.total) + "<small>vale hoy</small>";
  put.innerHTML = inv.invested ? usd(inv.invested) + "<small>puesto</small>" : "—";
  if (inv.invested) {
    $("b", res).textContent = (g >= 0 ? "+" : "−") + usd(Math.abs(g));
    $("b", res).className = tone(g);
    $("small", res).textContent = signed((g / inv.invested) * 100);
  }
  li.onclick = () => show("inversiones");
  return li;
}
function renderFinance() {
  const d = fin;
  if (!d) return;
  if (d.configured === false) { $("#fin-upd").textContent = "Conectá tus finanzas en config.json (ver README)"; return; }
  if (!d.projects) { $("#fin-upd").textContent = d.error ? "La fuente no respondió" : ""; return; }
  const cur = d.currency, ys = finYears(), cy = curYear(), ms = finMonths(), cm = curMonth();
  if (!ms.includes(finMonth)) finMonth = null;
  const sm = selMonth(), byMonth = finPeriod === "month";
  if (!ys.includes(finYear)) finYear = cy;
  if (byMonth) finYear = +sm.slice(0, 4); // el año sigue al mes que se ve: el flujo y "Resultado año" son los suyos
  const now = byMonth ? sm === cm : finYear === cy; // el mes o el año en curso
  $("#fz-year").textContent = finYear;
  $("#fz-month").textContent = sm === cm ? "Este mes" : monthName(sm);
  $$("[data-fstep]").forEach((b) => { const s = +b.dataset.fstep; b.disabled = byMonth ? !ms[ms.indexOf(sm) + s] : !ys.includes(finYear + s); });
  const pick = (p) => (byMonth ? pmonth(p, sm) : pyear(p, finYear));
  const rows = d.projects.map((p) => { const t = tot(pick(p)); return { name: p.name, raw: pick(p), t, k: t ? t.inc - t.exp : null }; });
  // Inversiones, como un proyecto más: su ganancia pasada a pesos solo para ordenarla. Al resultado del año en
  // curso suma lo que valen hoy (no la ganancia); al del mes, nada; en los años pasados no está (no hay su valor de entonces)
  if (now && inv && inv.total != null) rows.push({ inv: true, k: inv.invested ? (inv.total - inv.invested) * (inv.fx ? inv.fx.rate : 1) : null });
  // de mayor a menor resultado; los que no tienen nada, al final
  rows.sort((a, b) => (a.k === null) - (b.k === null) || b.k - a.k);
  let ti = 0, tg = 0, tf = 0, tv = 0;
  const ol = $("#fin-rows");
  ol.textContent = "";
  const empty = [];
  rows.forEach((r) => {
    if (r.inv) return ol.appendChild(invRow());
    if (!r.t) return empty.push(r.name);
    const li = finRow(), [a, inc, exp, res] = li.children;
    $(".fz-n", a).textContent = r.name;
    li.onclick = () => openDetail("fin", r.name, finPeriod);
    ti += r.t.inc; tg += r.t.exp; tf += r.raw.fixed || 0; tv += r.raw.variable || 0;
    const v = r.t.inc - r.t.exp;
    inc.textContent = money(r.t.inc, cur);
    exp.textContent = money(-r.t.exp, cur);
    $("b", res).textContent = money(v, cur);
    $("b", res).className = tone(v);
    $("small", res).textContent = r.t.inc ? "Margen " + num((v / r.t.inc) * 100) + " %" : "";
    ol.appendChild(li);
  });
  // los que no tuvieron movimientos, juntos en una fila: uno por fila no entraban y se pisaban
  if (empty.length) {
    const li = finRow(), a = li.firstElementChild;
    li.replaceChildren(a); // sin números: el texto usa todo el ancho
    a.style.gridColumn = "1 / -1";
    li.className = "quiet";
    li.style.cursor = "default";
    $(".fz-n", a).textContent = "Sin movimientos";
    $("small", a).textContent = empty.join(", ");
    ol.appendChild(li);
  }
  // resumen del período: resultado, cobros, gastos y cuánto de lo cobrado se fue en gastos
  const iv = finPeriod === "year" && now ? invToday(cur) : null;
  const res = ti - tg + (iv || 0), gp = ti ? Math.min(100, (tg / ti) * 100) : tg ? 100 : 0;
  $("#fz-label").textContent = byMonth ? (now ? "Resultado del mes" : "Resultado " + monthName(sm)) : "Resultado " + finYear + (now ? " · en curso" : "");
  const big = $("#fin-tr");
  big.textContent = money(res, cur);
  big.className = "fz-big " + (res < 0 ? "down" : "");
  const margin = !ti && !tg ? "Sin movimientos" : ti ? "Margen " + num(((ti - tg) / ti) * 100) + " %" : "Sin cobros";
  $("#fz-note").textContent = iv != null ? margin + " · con inversiones " + moneyShort(iv, cur) : margin;
  $("#fin-ti").textContent = money(ti, cur);
  $("#fin-tg").textContent = money(-tg, cur);
  $("#fz-fv").textContent = moneyShort(-tf, cur) + " / " + moneyShort(-tv, cur);
  $("#fz-bar .g").style.width = gp + "%";
  $("#fz-bar .r").style.width = (ti || tg ? 100 - gp : 0) + "%";
  $("#fz-gp").textContent = num(gp) + " %";
  $("#fz-rp").textContent = num(100 - gp) + " %";
  // indicadores del flujo: el saldo es de hoy; el mes y el año, los que se ven (viendo un año, el mes es el actual)
  const months = d.months || [];
  let bal = d.opening || 0;
  months.forEach((m) => { bal += m.income - m.expenses; });
  const fy = finYear, km = byMonth ? sm : cm;
  const sum = (f) => d.projects.reduce((a, p) => { const t = tot(f(p)); return a + (t ? t.inc - t.exp : 0); }, 0);
  $("#fin-m").previousElementSibling.textContent = "Resultado " + (km === cm ? "mes" : MES[+km.slice(5) - 1]); // sin el año: no entra, y está al lado
  $("#fin-y").previousElementSibling.textContent = "Resultado " + fy;
  $("#fin-fy").textContent = fy;
  [["#fin-bal", bal], ["#fin-m", sum((p) => pmonth(p, km))], ["#fin-y", sum((p) => pyear(p, fy))]].forEach(([id, v]) => {
    const el = $(id);
    el.textContent = moneyShort(v, cur);
    el.className = v >= 0 ? "" : "down";
  });
  $("#fin-upd").textContent = d.refreshing ? "Actualizando…" : d.error ? "Sin actualizar · la fuente no respondió" : ago(d.ts).replace("hace ", "Actualizado hace ");
  drawFinance();
}
render.finance = (d) => { fin = d; renderFinance(); if (dt) paintDetail(); };
// tocar el mes cuando ya se ve un mes vuelve al actual
$$("[data-fp]").forEach((b) => { b.onclick = () => { if (!fin) return; if (b.dataset.fp === "month" && finPeriod === "month") finMonth = null; setFin(b.dataset.fp); }; });
$$("[data-fstep]").forEach((b) => { b.onclick = () => fin && moveFin(+b.dataset.fstep); });
// tocar "Actualizado hace…" pide los datos ya, sin esperar los 10 minutos
$("#fin-upd").onclick = () => { if (fin && fin.projects) { cmd("finance", "refresh"); $("#fin-upd").textContent = "Actualizando…"; } };
// deslizar el estado de resultados a la izquierda o la derecha: un mes o un año más o menos (el toque no abre el proyecto)
{
  const board = $("#tab-finanzas .board");
  let start = null, swiped = false;
  board.addEventListener("pointerdown", (e) => { start = [e.clientX, e.clientY]; swiped = false; });
  board.addEventListener("pointerup", (e) => {
    if (!start || !fin) return;
    const dx = e.clientX - start[0], dy = e.clientY - start[1];
    start = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy)) { swiped = true; moveFin(dx < 0 ? 1 : -1); }
  });
  board.addEventListener("click", (e) => { if (swiped) { swiped = false; e.stopPropagation(); } }, true);
}
// curva suave y monótona (como "monotone" de Recharts): no se pasa de los valores reales
function smoothPath(c, P) {
  const n = P.length;
  if (!n) return;
  c.moveTo(P[0][0], P[0][1]);
  if (n < 3) { if (n === 2) c.lineTo(P[1][0], P[1][1]); return; }
  const d = [], m = [];
  for (let i = 0; i < n - 1; i++) d.push((P[i + 1][1] - P[i][1]) / (P[i + 1][0] - P[i][0] || 1));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]);
  for (let i = 0; i < n - 1; i++) {
    const h = (P[i + 1][0] - P[i][0]) / 3;
    c.bezierCurveTo(P[i][0] + h, P[i][1] + m[i] * h, P[i + 1][0] - h, P[i + 1][1] - m[i + 1] * h, P[i + 1][0], P[i + 1][1]);
  }
}
function roundBox(c, x, y, w, h, r) {
  c.beginPath(); c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
// Flujo de fondos: ingresos y gastos como áreas suaves, el saldo como línea; sel = mes tocado (muestra sus números)
function drawFinance(cv = $("#fin-chart"), d = fin && finView(), sel = null) {
  if (!d || !d.months || !d.months.length || !cv.offsetParent) return;
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ms = d.months, n = ms.length, L = 56, pad = 16, bottom = h - 26, top = 12, cur = fin && fin.currency;
  let bal = d.opening || 0;
  const bals = ms.map((m) => (bal += m.income - m.expenses));
  let hi = Math.max.apply(null, ms.map((m) => Math.max(m.income, m.expenses)).concat(bals, [1]));
  let lo = Math.min.apply(null, bals.concat([0]));
  const step = niceStep((hi - lo) / 4 || 1);
  hi = Math.ceil(hi / step) * step; lo = Math.floor(lo / step) * step;
  const Y = (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  const x0 = n > 1 ? L + pad : (L + w) / 2, dx = n > 1 ? (w - L - 2 * pad) / (n - 1) : 1, X = (i) => x0 + dx * i;
  cv._fin = { n, x0, dx };
  const short = (v) => (Math.abs(v) >= 1e6 ? num(v / 1e6, step < 1e6 ? 1 : 0) + " M" : Math.abs(v) >= 1e3 ? num(v / 1e3) + " mil" : num(v));
  // grilla con el eje en pesos y los meses abajo
  c.font = "500 12px Geist, sans-serif"; c.lineWidth = 1; c.textAlign = "right";
  for (let v = lo; v <= hi + step / 2; v += step) {
    const y = Math.round(Y(v)) + 0.5;
    c.strokeStyle = Math.abs(v) < step / 2 ? "rgba(255,255,255,.16)" : "rgba(255,255,255,.055)";
    c.beginPath(); c.moveTo(L, y); c.lineTo(w, y); c.stroke();
    c.fillStyle = "#737373"; c.fillText(short(v), L - 8, y + 4);
  }
  c.textAlign = "center";
  ms.forEach((m, i) => {
    c.fillStyle = i === sel ? "#fafafa" : "#737373";
    c.fillText(new Date(m.month + "-15T12:00").toLocaleDateString("es-AR", { month: "short" }).replace(".", ""), X(i), h - 7);
  });
  const S = [
    { y: ms.map((m) => m.income), color: POS, rgb: "52,211,153", fill: 0.26, label: "Ingresos" },
    { y: ms.map((m) => m.expenses), color: NEG, rgb: "248,113,113", fill: 0.16, label: "Gastos" },
    { y: bals, color: "#58b4f5", rgb: "88,180,245", fill: 0, label: d.balLabel || "Saldo" },
  ];
  const y0 = Y(Math.max(lo, 0));
  S.forEach((s) => {
    const P = s.y.map((v, i) => [X(i), Y(v)]);
    if (s.fill && n > 1) {
      c.beginPath(); smoothPath(c, P); c.lineTo(X(n - 1), y0); c.lineTo(X(0), y0); c.closePath();
      const g = c.createLinearGradient(0, top, 0, y0);
      g.addColorStop(0, "rgba(" + s.rgb + "," + s.fill + ")"); g.addColorStop(1, "rgba(" + s.rgb + ",0)");
      c.fillStyle = g; c.fill();
    }
    c.beginPath(); smoothPath(c, P);
    c.strokeStyle = s.color; c.lineWidth = 2.5; c.lineJoin = c.lineCap = "round";
    c.shadowColor = "rgba(" + s.rgb + ",.55)"; c.shadowBlur = 10;
    c.stroke();
    c.shadowBlur = 0;
  });
  const dot = (x, y, col, r) => { c.fillStyle = col; c.strokeStyle = "#141416"; c.lineWidth = 2; c.beginPath(); c.arc(x, y, r, 0, 6.2832); c.fill(); c.stroke(); };
  if (sel == null) { // sin tocar: marca el último mes
    S.forEach((s) => dot(X(n - 1), Y(s.y[n - 1]), s.color, 4.5));
    return;
  }
  // mes tocado: guía, puntos y un cuadro con sus números
  const sx = Math.round(X(sel)) + 0.5;
  c.strokeStyle = "rgba(255,255,255,.25)"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(sx, top); c.lineTo(sx, bottom); c.stroke();
  S.forEach((s) => dot(X(sel), Y(s.y[sel]), s.color, 5.5));
  const bw = 190, bh = 98;
  let bx = X(sel) + 14;
  if (bx + bw > w) bx = X(sel) - 14 - bw;
  roundBox(c, bx, top, bw, bh, 10);
  c.fillStyle = "rgba(20,20,22,.96)"; c.fill();
  c.strokeStyle = "rgba(255,255,255,.1)"; c.lineWidth = 1; c.stroke();
  c.textAlign = "left"; c.font = "600 14px Geist, sans-serif"; c.fillStyle = "#fafafa";
  const t = new Date(ms[sel].month + "-15T12:00").toLocaleDateString("es-AR", { month: "long", year: "numeric" });
  c.fillText(t.charAt(0).toUpperCase() + t.slice(1), bx + 14, top + 24);
  S.forEach((s, k) => {
    const y = top + 48 + k * 20;
    c.fillStyle = s.color; c.beginPath(); c.arc(bx + 18, y - 4, 4, 0, 6.2832); c.fill();
    c.font = "400 13px Geist, sans-serif"; c.fillStyle = "#a3a3a3"; c.textAlign = "left"; c.fillText(s.label, bx + 30, y);
    c.font = "600 13px Geist, sans-serif"; c.fillStyle = "#fafafa"; c.textAlign = "right"; c.fillText(moneyShort(s.y[sel], cur), bx + bw - 14, y);
  });
}
// tocar o arrastrar sobre el flujo muestra los números de ese mes; al soltar, se va
const finIndex = (e) => { const g = e.currentTarget._fin; return g ? Math.max(0, Math.min(g.n - 1, Math.round((e.offsetX - g.x0) / g.dx))) : null; };
["pointerdown", "pointermove"].forEach((ev) => $("#fin-chart").addEventListener(ev, (e) => drawFinance(e.currentTarget, fin && finView(), finIndex(e))));
["pointerup", "pointerleave", "pointercancel"].forEach((ev) => $("#fin-chart").addEventListener(ev, (e) => drawFinance(e.currentTarget)));

// ---------- Arranque (al final: todo lo de arriba ya está definido) ----------
// Datos de muestra para revisar el diseño (?demo=1); nunca se usan con la PC real.
if (qs.get("demo")) {
  const t = Date.now() / 1000;
  render.claude({
    sessions: [
      { id: "a", title: "Cabina: rediseño pit board", project: "cabina", state: "trabajando", ts: t - 40 },
      { id: "b", title: "API de pedidos: reintentos", project: "api", state: "permiso", ts: t - 120 },
      { id: "c", title: "Tienda: carrito nuevo", project: "tienda", state: "esperando", ts: t - 900 },
      { id: "d", title: "Landing de producto", project: "landing", state: "quieto", ts: t - 3000 },
    ],
    usage: { five_hour: { pct: 42, resets: new Date(Date.now() + 2.5 * 36e5).toISOString() }, seven_day: { pct: 83, resets: new Date(Date.now() + 3 * 864e5).toISOString() }, fable: { pct: 12, resets: new Date(Date.now() + 3 * 864e5).toISOString() } },
  });
  render.pc({ cpu: 23, ram: 61, ramGb: 19.6, ramTotal: 32, down: 840000, up: 52000, gpu: { load: 8, temp: 64, mem: 31, watts: 22 } });
  render.music({ active: true, app: "Spotify", title: "Tema de prueba", artist: "Artista", art: null, playing: true, dur: 651, start: t - 190, sp: { liked: true } });
  if (qs.get("demo") === "queue") {
    show("musica");
    render["music.queue"]([["Tema dos", "Artista"], ["Otro tema de prueba con nombre largo", "Banda, Invitado"], ["Tema cuatro", "Artista"], ["Tema cinco", "Otra banda"]].map(([name, sub]) => ({ name, sub, img: null })));
  }
  const dq = qs.get("demo") === "qualy"; // ?demo=race o ?demo=qualy, y &gap=1|2 para la referencia de la placa
  render["race.state"]({ on: dq || qs.get("demo") === "race" });
  if (dq || qs.get("demo") === "race") {
    show("estrategia");
    const pts = [];
    for (let i = 0; i < 300; i++) { const a = (i / 300) * 6.2832; pts.push([0.5 + 0.48 * Math.cos(a) * (1 + 0.25 * Math.sin(2 * a)), 0.3 + 0.28 * Math.sin(a)]); }
    render["race.track"]({ name: "Spa", pts, rec: 100 });
    const drv = (pos, num, name, gap, extra) => Object.assign({ pos, num, name, ir: 2140, lic: "A 3.21", gap, lap: 0, pit: false, me: false }, extra);
    const names = ["Lucas Ferreyra", "Ana Quiroga", "Bruno Sosa", "Mateo Ríos", "Sofía Albornoz", "Vos", "Diego Paz", "Nico Vidal", "Julia Mena", "Tomás Ibarra", "Iván Luna", "Caro Bustos", "Pablo Rey"];
    const std = names.map((name, i) => ({ pos: i + 1, num: 3 + i * 4, name, last: 138.6 + i * 0.21, best: 138.201 + i * 0.1406, gap: dq ? i * 0.1406 : i * 2.3, pit: i === 7, me: i === 5 }));
    const raceDemo = {
      hdr: { track: "Circuit de Spa-Francorchamps", type: dq ? "Open Qualify" : "Race", lap: 7, laps: dq ? null : 20, timeRem: dq ? 754 : null, pos: 6, last: 139.512, best: 138.904 },
      std, p1: { best: 138.201, name: names[0], me: false },
      live: { delta: -0.14, ahead: dq ? null : { pos: 5, name: names[4], gap: 0.6, laps: 0 }, behind: dq ? null : { pos: 7, name: names[6], gap: 0.8, laps: 0 } },
      rel: [drv(3, 44, "Lucas Ferreyra", 3.4, { lap: 1 }), drv(4, 7, "Mateo Ríos", 1.9), drv(5, 21, "Sofía Albornoz", 0.6),
        drv(6, 18, "Vos", 0, { me: true }), drv(7, 3, "Diego Paz", 0.8), drv(8, 55, "Nico Vidal", 2.2, { pit: true }), drv(19, 9, "Tomás Ibarra", 4.1, { lap: -1 })],
      fuel: { fuel: 24.6, avg: 2.84, lapsLeft: 8.7, toGo: 13, need: 17.2 },
    };
    render.race(raceDemo);
    gapMode = +qs.get("gap") || 0;
    render.race(raceDemo);
    render["race.cars"]([[0.12, 0, 0], [0.31, 0, 0], [0.33, 0, 0], [0.35, 1, 0], [0.37, 0, 0], [0.4, 0, 1], [0.7, 0, 0]]);
  }
  if (["crypto", "dca", "news"].includes(qs.get("demo"))) { show("inversiones");
    const dh = []; // DCA inventado: US$ 50 por semana durante 30 semanas
    for (let i = 0; i < 210; i++) {
      const a = 50 * (Math.floor(i / 7) + 1), v = Math.round(a * (0.92 + 0.1 * Math.sin(i / 23 + 0.4))), q = dh[i - 1];
      dh.push([new Date(Date.now() - (209 - i) * 864e5).toISOString().slice(0, 10), v, a, Math.round(60000 * (1 + 0.18 * Math.sin(i / 23))), null,
        q ? ((v - (a - q[2])) / q[1] - 1) * 100 : null]);
    }
    render.investments({ configured: true, refreshable: true, fx: { currency: "ARS", rate: 1750 }, total: 3966, invested: 5000, ch24: -367, ch24Pct: -8.5, ts: t - 120, assets: [
    { symbol: "BTC", qty: 0.03, value: 1581, price: 52713, ch24: -11.7, alloc: 39.9, pnl: -419, pnlPct: -21, invested: 2000, ch7: -9.2, ch30: -18.4 },
    { symbol: "SOL", qty: 15, value: 962, price: 64.13, ch24: -11.4, alloc: 24.2, pnl: -238, pnlPct: -19.8, invested: 1200, ch7: -12.1, ch30: -25 },
    { symbol: "ETH", qty: 0.5, value: 758, price: 1516.9, ch24: 2.3, alloc: 19.1, pnl: -242, pnlPct: -24.2, invested: 1000, ch7: 1.4, ch30: -15.3 },
    { symbol: "LINK", qty: 80, value: 665, price: 8.31, ch24: -7.1, alloc: 16.8, pnl: -135, pnlPct: -16.9, invested: 800, ch7: -4, ch30: -11 }],
    history: (() => { // inventada: [fecha, valor, invertido, BTC, ETH, % del día sin aportes]
      const h = [];
      for (let i = 0; i < 200; i++) {
        const v = Math.round(4000 + 900 * Math.sin(i / 14) - i * 4), iv = Math.round(3800 + i * 10), prev = h[i - 1];
        h.push([new Date(Date.now() - (199 - i) * 864e5).toISOString().slice(0, 10), v, iv, Math.round(60000 + 8000 * Math.sin(i / 20) - i * 30),
          Math.round(2000 + 300 * Math.sin(i / 17) - i * 2), prev ? ((v - (iv - prev[2])) / prev[1] - 1) * 100 : null]);
      }
      return h;
    })(),
    dca: { signal: "x2", invested: 1500, value: 1380, btcOnly: 1350, diffUSD: 30, diffPct: 2.2, weeks: 30, activations: 30, avgWeekly: 50, lastDate: new Date(Date.now() - 3 * 864e5).toISOString(),
      history: dh, plan: { name: "Semanal", amount: 50, next: new Date(Date.now() + 4 * 864e5).toISOString(), allocations: [{ symbol: "BTC", pct: 50 }, { symbol: "ETH", pct: 25 }, { symbol: "SOL", pct: 15 }, { symbol: "LINK", pct: 10 }] } },
    news: [{ week: "2026-12-07", tone: "up", level: "Compras grandes", title: "Los fondos compraron la caída y el miedo de la semana no tuvo sustento",
      tags: ["Miedo para comprar barato", "Ballenas acumulan", "ETFs +$1.20B"], points: ["Los fondos cotizados sumaron USD 1.200 M en la semana: los grandes compraron la caída del martes.",
        "El rumor que disparó la baja se desmintió: fue miedo para comprar barato, no un peligro real.",
        "Ninguna regla de salida se activó: seguí con el DCA de siempre, sin cambios.", "A vigilar: el dato de inflación del miércoles."],
      summary: "### Panorama\nSemana movida: el precio cayó un **9 %** el martes por un rumor regulatorio que se desmintió el jueves. El volumen fue alto y la recuperación llegó antes del cierre semanal. " +
        "Los indicadores de miedo tocaron su nivel más bajo en tres meses, algo que en el pasado coincidió más con pisos que con techos. " +
        "Las monedas chicas cayeron el doble que BTC y ETH, y el dominio de BTC subió un punto: el dinero buscó lo más líquido mientras duró el susto. " +
        "El viernes el precio recuperó la mitad de la caída con volumen menor, señal de que los vendedores ya se habían cansado.\n" +
        "### Qué hicieron los grandes\nLos fondos cotizados sumaron entradas netas por USD 1.200 M, la mejor semana desde agosto. Las billeteras con más de 1.000 BTC aumentaron sus saldos por cuarta semana seguida " +
        "y las reservas en los exchanges siguieron bajando, señal de que se compra para guardar y no para vender. " +
        "Las empresas que guardan BTC en su balance anunciaron compras por otros USD 300 M, y los mineros vendieron menos que el promedio del mes. " +
        "Del lado de las ventas, solo un fondo chico redujo su posición, por rebalanceo y no por miedo.\n" +
        "### ¿Peligro real o miedo para comprar barato?\nMiedo para comprar barato. El rumor que disparó la caída no se confirmó y los grandes usaron la baja para acumular. " +
        "El riesgo a vigilar es macro: el dato de inflación del miércoles puede mover todo el mercado, pero no cambia la tendencia de fondo.\n" +
        "### Qué hago yo\n- Seguí con el DCA de siempre, sin duplicar.\n- No vendas: ninguna regla de salida se activó.\n- Si el precio vuelve a la zona de la caída del martes, es buen momento para la compra x2 que permite el plan." },
      { week: "2026-11-30", tone: "neutral", level: "Semana normal", title: "Semana tranquila: flujos chicos y precio de lado", tags: ["Sin señal clara", "Ballenas quietas", "ETFs +$180M"],
        summary: "### Panorama\nPoco movimiento y volumen bajo.\n### Qué hago yo\n- Seguí con el DCA." }] });
    if (qs.get("demo") === "dca") openDetail("dca", null, qs.get("tab"));
    if (qs.get("demo") === "news") { openNews(); if (qs.get("full")) $("#nv-more").click(); } }
  if (qs.get("demo") === "analyst") { // chat inventado, a mitad de una respuesta
    show("inversiones");
    render.analyst({ configured: true, busy: true, status: "Buscando: análisis técnico de BTC (1d)", messages: [
      { role: "user", content: "¿Cómo viene el portafolio esta semana?" },
      { role: "assistant", content: "## Resumen\n\nEl portafolio cayó **8,5 %** en la semana, casi igual que BTC.\n\n| Activo | Peso | 7d |\n|---|---|---|\n| BTC | 50 % | −9,2 % |\n| ETH | 25 % | +1,4 % |\n\n- El DCA sigue en ritmo normal.\n- No hay señal de venta." },
      { role: "user", content: "¿Conviene comprar más ETH?" }],
      live: "Mirando el gráfico diario de ETH: el RSI está en **38**, cerca de sobreventa…" });
    $("#an-open").click();
  }
  if (qs.get("demo") === "deploys") { show("deploys"); render.deploys({
    runs: [{ repo: "tienda", workflow: "Deploy", branch: "main", status: "completed", conclusion: "success", ts: t - 300 },
      { repo: "api", workflow: "CI", branch: "main", status: "completed", conclusion: "failure", ts: t - 4000 },
      { repo: "landing", workflow: "Build", branch: "dev", status: "in_progress", conclusion: null, ts: t - 30 }],
    ci: { repo: "api", state: "busy", queue: [{ title: "Agrega pagos con QR", workflow: "CI", branch: "feat/qr", status: "in_progress", ts: t - 400 },
      { title: "Corrige el login", workflow: "CI", branch: "fix/login", status: "queued", ts: t - 200 }] },
    vps: { usersNow: 3, usersDay: 40, load: 22, ram: 41, ts: t - 30, apps: [{ name: "tienda", host: "tienda.example.com", up: true, uptime: "hace 2 días" },
      { name: "api", host: "api.example.com", up: false, deploying: true }] },
    servers: [{ name: "Mi web", host: "example.com", up: true, ms: 120, ts: t - 20 }] }); }
  const wk = [[2, 27, 15, 10, 0], [81, 25, 14, 90, 8], [95, 23, 14, 80, 30], [3, 21, 12, 20, 0], [0, 24, 11, 0, 0], [1, 26, 13, 5, 0], [61, 20, 12, 70, 4], [2, 22, 11, 15, 0]];
  render.weather({ temp: 24, text: "Parcialmente nublado", code: 2, day: true, max: 27, min: 15, rain: 10, week: { name: "Casa",
    days: wk.map(([code, max, min, rain, mm], i) => ({ date: new Date(t * 1000 + i * 864e5).toISOString().slice(0, 10), code, text: { 0: "Despejado", 1: "Casi despejado", 2: "Parcialmente nublado", 3: "Nublado", 61: "Lluvia", 81: "Chaparrones", 95: "Tormenta" }[code], max, min, rain, mm })) } });
  if (qs.get("demo") === "wx") openDetail("wx");
  if (qs.get("demo") === "finance") { show("finanzas"); render.finance({ configured: true, currency: "ARS", period: "2026-12", ts: t - 60, opening: 250000,
    projects: [{ name: "Tienda online", month: { income: 820000, fixed: 210000, variable: 95000, lines: [{ type: "income", name: "Ventas web", amount: 640000 },
        { type: "income", name: "Ventas mayoristas", amount: 180000 }, { type: "fixed", name: "Hosting", amount: 150000 }, { type: "fixed", name: "Dominio", amount: 60000 },
        { type: "variable", name: "Comisiones de pago", amount: 55000 }, { type: "variable", name: "Publicidad", amount: 40000 }] },
      year: { income: 7900000, fixed: 2400000, variable: 980000 },
        // con fijos, variables y conceptos por mes: al pasar de mes con ‹ › se ve el detalle completo
        months: [["2026-07", 610000, 330000], ["2026-08", 700000, 290000], ["2026-09", 560000, 410000], ["2026-10", 760000, 300000],
          ["2026-11", 790000, 320000], ["2026-12", 820000, 305000]].map(([month, income, expenses]) => ({ month, income, expenses, fixed: 210000, variable: expenses - 210000,
            lines: [{ type: "income", name: "Ventas web", amount: income }, { type: "fixed", name: "Hosting", amount: 150000 }, { type: "fixed", name: "Dominio", amount: 60000 },
              { type: "variable", name: "Publicidad", amount: expenses - 210000 }] })) },
      // solo el flujo (sin fijos ni variables): los meses pasados muestran una sola fila de gastos
      { name: "App de turnos", month: { income: 410000, fixed: 120000, variable: 30000 }, year: { income: 3600000, fixed: 1300000, variable: 290000 },
        months: [["2026-10", 380000, 150000], ["2026-11", 395000, 150000], ["2026-12", 410000, 150000]].map(([month, income, expenses]) => ({ month, income, expenses })) },
      { name: "Consultoría", month: { income: 300000, fixed: 0, variable: 45000 }, year: { income: 2950000, fixed: 0, variable: 410000 } },
      { name: "Blog", month: null, year: { income: 60000, fixed: 48000, variable: 0 } }],
    months: [["2026-07", 980000, 760000], ["2026-08", 1150000, 820000], ["2026-09", 1080000, 990000], ["2026-10", 1320000, 870000],
      ["2026-11", 1410000, 905000], ["2026-12", 1530000, 500000]].map(([month, income, expenses]) => ({ month, income, expenses })) }); }
  if (qs.get("demo") === "perm") render.alerts({ perm: [{ id: "x", project: "api", tool: "Bash", detail: "$ npm run deploy -- --prod", ts: t - 25, wait: 110, choices: { kind: "perm", always: qs.get("solo") ? [] : ["Sí, y no volver a preguntar por Bash(npm run deploy:*)"] } }], toasts: [] }); // &solo=1: sin "Sí siempre"
  if (qs.get("demo") === "conv") { show("claude"); render["claude.conv"]({ id: "a", title: "Cabina: rediseño pit board", msgs: [
    { who: "tu", text: "revisa la resolución de esa tablet y adaptá todo a eso" },
    { who: "claude", text: "La tablet mide 1024×768 apaisada. Rehago la interfaz a esa medida." },
    { who: "tool", text: "Write · app.css" }] }); }
} else {
  if (TOPICS[qs.get("tab")]) show(qs.get("tab"));
  connect();
  if (qs.get("sp")) setTimeout(openSpotify, 1500);
}
tick();
