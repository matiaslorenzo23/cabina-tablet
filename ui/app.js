"use strict";
// Cabina: interfaz de la tablet. Recibe por WebSocket solo los temas de la pestaña visible (+ avisos).

const qs = new URLSearchParams(location.search);
const token = qs.get("t") || localStorage.getItem("t") || "";
if (qs.get("t")) localStorage.setItem("t", token);

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const ALWAYS = ["alerts", "_ui", "race.state"];
const TOPICS = {
  inicio: ["pc", "music", "claude", "weather", "mixer", "yt"], claude: ["claude", "claude.conv"], musica: ["music", "mixer", "spotify", "yt"],
  estrategia: ["race", "race.cars", "race.track"], carrera: [], inversiones: ["investments"], finanzas: ["finance"], deploys: ["deploys"],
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
  if (name === "estrategia") drawMap();
  if (name === "inversiones") drawChart();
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
    setPl(root, "net", rate(d.down), "Subida " + rate(d.up));
    PC_KEYS.forEach(([k]) => spark($('[data-k="' + k + '"] canvas', root), hist[k], k === "net" ? 0 : 100));
  });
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

const LIMITS = [["five_hour", "5 h"], ["seven_day", "Semana"]];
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
  if (!ask) {
    let n = 1;
    const add = (text, cls, fn) => { const b = optRow(n++, text, cls); b.onclick = fn; opts.appendChild(b); };
    add("Sí", "yes", () => decide({ choice: "allow" }));
    (ch.always || []).forEach((label, i) => add(label, "", () => decide({ choice: "always", index: i })));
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
  opts.appendChild(pc);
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
render.weather = (d) => {
  $("#wx").hidden = false;
  const kind = d.code != null ? wxKind(d.code) : WX_WORDS[String(d.icon || "").toLowerCase()];
  $("#wx-ico").innerHTML = kind ? '<svg viewBox="-4 -4 32 32" overflow="visible">' + WX_ICONS[kind](d.day !== false) + "</svg>" : "";
  $("#wx-t").textContent = d.temp != null ? d.temp + "°" : "";
  $("#wx-d").textContent = d.text;
  $("#wx-r").textContent = [d.max != null && "Máx " + d.max + "°", d.min != null && "Mín " + d.min + "°",
    d.rain != null && "Lluvia " + d.rain + " %"].filter(Boolean).join(" · ");
};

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
  return Array.from(ol.children).slice(0, n);
}
const num = (x, d = 0) => Number(x).toLocaleString("es-AR", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (x) => "US$ " + num(x);
const signed = (x, d = 1, suf = " %") => (x >= 0 ? "+" : "−") + num(Math.abs(x), d) + suf;
const lapTime = (s) => (s > 0 ? Math.floor(s / 60) + ":" + ("0" + (s % 60).toFixed(3)).slice(-6).replace(".", ",") : "—");

// ---------- Carrera (iRacing) ----------
let raceOn = null, raceView = "rel", race = null, track = null, cars = [], mapPath = null;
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
  li.innerHTML = '<span class="r-p num"></span><span class="r-num num"></span><div class="r-txt"><div class="r-name"></div><div class="r-meta"></div></div><span class="r-gap num"></span>';
  return li;
}
const TYPE_ES = { Race: "Carrera", Practice: "Práctica", "Open Qualify": "Clasificación", "Lone Qualify": "Clasificación", Qualify: "Clasificación", "Offline Testing": "Prueba", Warmup: "Calentamiento" };
render.race = (d) => {
  race = d;
  const h = d.hdr;
  $("#r-title").textContent = h.track || "Carrera";
  const lap = h.laps ? "Vuelta " + h.lap + "/" + h.laps : h.timeRem != null ? "Quedan " + mmss(h.timeRem) : "Vuelta " + h.lap;
  $("#r-sub").textContent = [TYPE_ES[h.type] || h.type, lap, "Mejor " + lapTime(h.best)].join(" · ");
  $("#r-pos").textContent = h.pos > 0 ? "P" + h.pos : "";
  const rows = raceView === "rel" ? d.rel : d.std;
  slots($("#r-rows"), raceView === "rel" ? 7 : 13, raceRow).forEach((li, i) => {
    const r = rows[i];
    li.className = r ? (r.me ? "me" : "") + (r.pit ? " pit" : "") + (r.lap > 0 ? " lap-up" : r.lap < 0 ? " lap-down" : "") : "empty";
    if (!r) return;
    $(".r-p", li).textContent = r.pos > 0 ? r.pos : "";
    $(".r-num", li).textContent = "#" + r.num;
    $(".r-name", li).textContent = r.name;
    const meta = r.me ? ["Última " + lapTime(h.last), "Mejor " + lapTime(h.best)] : raceView === "rel"
      ? [r.lic, r.ir ? num(r.ir / 1000, 1) + "k" : "", r.lap > 0 ? "una vuelta adelante" : r.lap < 0 ? "una vuelta atrás" : "", r.pit ? "en boxes" : ""]
      : ["Última " + lapTime(r.last), "Mejor " + lapTime(r.best), r.pit ? "en boxes" : ""];
    $(".r-meta", li).textContent = meta.filter(Boolean).join(" · ");
    $(".r-gap", li).textContent = r.me ? "" : raceView === "rel" ? num(r.gap, 1) : r.gap > 0 ? "+" + num(r.gap, 1) : "";
  });
  const f = d.fuel;
  $("#f-laps").textContent = f.lapsLeft != null ? num(f.lapsLeft, 1) : "—";
  $("#f-sub").textContent = num(f.fuel, 1) + " L" + (f.avg ? " · " + num(f.avg, 2) + " L por vuelta" : " · midiendo consumo");
  $("#f-need").textContent = f.need == null ? (f.toGo != null ? "Faltan " + num(f.toGo, 1) + " vueltas" : "")
    : f.need > 0 ? "Cargá " + num(f.need, 1) + " L para terminar" : "Te alcanza para terminar";
  const tg = $("#tires");
  if (!tg.children.length) ["LF", "RF", "LR", "RR"].forEach((w) => {
    const el = document.createElement("div");
    el.className = "tire"; el.dataset.w = w;
    el.innerHTML = "<i></i><b class=num></b><span class=num></span>";
    $("i", el).textContent = { LF: "DI", RF: "DD", LR: "TI", RR: "TD" }[w];
    tg.appendChild(el);
  });
  Object.keys(d.tires).forEach((w) => {
    const t = d.tires[w], el = $('[data-w="' + w + '"]', tg);
    $("b", el).textContent = t.t ? t.t + "°" : "—";
    $("span", el).textContent = t.wear ? t.wear + " %" : "";
  });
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
function coinRow() {
  const li = document.createElement("li");
  li.innerHTML = '<div><div class="c-sym"></div></div><div class="c-alloc"><div class="lim-track"><div class="lim-plate num"></div></div><div class="c-qty num"></div></div><span class="c-val num"></span><span class="c-ch num"></span><span class="c-tot num"><b></b><small></small></span>';
  return li;
}
render.investments = (d) => {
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
  $(".c-chart").hidden = $(".c-cap").hidden = !(d.history && d.history.length > 1);
  $(".dca").hidden = !d.dca;
  chartData = d.history || [];
  renderDca(d.dca);
  if (chartData.length) $("#c-from").textContent = new Date(chartData[0][0] + "T12:00").toLocaleDateString("es-AR", { day: "numeric", month: "short" });
  drawChart();
  $("#c-upd").textContent = d.error ? "Sin actualizar · la fuente no respondió" : ago(d.ts).replace("hace ", "");
  slots($("#c-rows"), 5, coinRow).forEach((li, i) => {
    const a = d.assets[i];
    li.classList.toggle("empty", !a);
    if (!a) return;
    $(".c-sym", li).textContent = a.symbol;
    const p = $(".lim-plate", li);
    p.style.width = Math.max(a.alloc, 4) + "%";
    p.textContent = num(a.alloc) + "%";
    $(".c-qty", li).textContent = num(a.qty, a.qty < 1 ? 4 : 2) + " " + a.symbol + (a.price ? " · " + usd(a.price) : "");
    $(".c-val", li).textContent = usd(a.value);
    const ch = $(".c-ch", li);
    ch.textContent = a.ch24 == null ? "" : signed(a.ch24);
    ch.className = "c-ch num " + (a.ch24 >= 0 ? "up" : "down");
    const tot = $(".c-tot", li);
    tot.className = "c-tot num " + (a.pnlPct >= 0 ? "up" : "down");
    $("b", tot).textContent = a.pnlPct == null ? "" : signed(a.pnlPct);
    $("small", tot).textContent = a.pnl == null ? "" : (a.pnl >= 0 ? "+" : "−") + usd(Math.abs(a.pnl));
  });
};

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
  $("#dca-sub").textContent = p ? usd(p.amount) + " por semana · próxima " +
    new Date(p.next).toLocaleString("es-AR", { weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(".", "") : "Sin plan activo";
  const box = $("#dca-alloc");
  box.textContent = "";
  (p ? p.allocations : []).forEach((a) => {
    const el = document.createElement("span");
    el.style.flex = a.pct + " 1 0";
    el.textContent = a.pct >= 8 ? a.symbol + " " + num(a.pct) + "%" : a.symbol;
    box.appendChild(el);
  });
}
let chartData = [];
function drawChart() {
  const cv = $("#c-chart");
  if (chartData.length < 2 || !cv.offsetParent) return;
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const vals = chartData.map((p) => p[1]).concat(chartData.map((p) => p[2]));
  const lo = Math.min.apply(null, vals) * 0.97, hi = Math.max.apply(null, vals) * 1.02;
  const top = 10, bot = h - 6, X = (i) => (i / (chartData.length - 1)) * (w - 90), Y = (v) => bot - ((v - lo) / (hi - lo)) * (bot - top);
  // referencias: máximo y mínimo del período
  c.font = "500 12px Barlow, sans-serif"; c.fillStyle = "#d2cbb9"; c.strokeStyle = "#4a443a"; c.lineWidth = 1;
  const vmax = Math.max.apply(null, chartData.map((p) => p[1])), vmin = Math.min.apply(null, chartData.map((p) => p[1]));
  [vmax, vmin].forEach((v) => {
    c.beginPath(); c.moveTo(0, Y(v) + 0.5); c.lineTo(w, Y(v) + 0.5); c.stroke();
  });
  const label = (v) => { // etiqueta con fondo del tablero, por encima de las líneas
    const t = usd(v), tw = c.measureText(t).width;
    c.fillStyle = "#000000"; c.fillRect(w - tw - 10, Y(v) - 9, tw + 10, 18);
    c.fillStyle = "#d2cbb9"; c.fillText(t, w - tw - 4, Y(v) + 4);
  };
  // invertido (punteado)
  c.setLineDash([4, 5]); c.strokeStyle = "#d2cbb9"; c.lineWidth = 1.5;
  c.beginPath(); chartData.forEach((p, i) => (i ? c.lineTo(X(i), Y(p[2])) : c.moveTo(X(i), Y(p[2])))); c.stroke();
  c.setLineDash([]);
  // valor
  c.beginPath(); chartData.forEach((p, i) => (i ? c.lineTo(X(i), Y(p[1])) : c.moveTo(X(i), Y(p[1]))));
  c.strokeStyle = "#fff8ec"; c.lineWidth = 2.5; c.lineJoin = "round"; c.stroke();
  c.lineTo(X(chartData.length - 1), bot); c.lineTo(0, bot); c.closePath();
  c.fillStyle = "rgba(255,248,236,.07)"; c.fill();
  const lx = X(chartData.length - 1), ly = Y(chartData[chartData.length - 1][1]);
  c.fillStyle = "#ffd21f"; c.beginPath(); c.arc(lx, ly, 5, 0, 6.2832); c.fill();
  label(vmax); label(vmin);
}

// ---------- Deploys ----------
function plainRow() {
  const li = document.createElement("li");
  li.innerHTML = '<span class="slot"><span class="plate"></span></span><div class="s-txt"><div class="s-title"></div><div class="s-meta"></div></div>' +
    '<span class="act" hidden><b class="num"></b><span class="num"></span></span>';
  return li;
}
const RUN = { success: ["OK", "st-go"], failure: ["Falló", "st-box"], cancelled: ["Cancel", "st-idle"], skipped: ["Salteado", "st-idle"], timed_out: ["Venció", "st-box"] };
render.deploys = (d) => {
  slots($("#d-runs"), 8, plainRow).forEach((li, i) => {
    const r = d.runs[i];
    li.classList.toggle("empty", !r);
    if (!r) return;
    const st = r.status !== "completed" ? ["Corre", "st-wait"] : RUN[r.conclusion] || ["Listo", "st-idle"];
    setPlate($(".plate", li), st[0], st[1]);
    $(".s-title", li).textContent = r.repo;
    $(".s-meta", li).textContent = [r.workflow, r.branch, ago(r.ts)].filter(Boolean).join(" · ");
  });
  const v = d.vps || {};
  $("#vps-now").textContent = v.usersNow != null ? v.usersNow : "—";
  $("#vps-day").textContent = v.usersDay != null ? v.usersDay : "—";
  $("#vps-cpu").textContent = v.load != null ? v.load + "%" : "—";
  $("#vps-ram").textContent = v.ram != null ? v.ram + "%" : "—";
  $("#vps-upd").textContent = v.error ? "El VPS no respondió" : v.ts ? "VPS · " + ago(v.ts) : "";
  const list = (v.apps || []).map((a) => ({ name: a.name, up: a.up, act: a.active, meta: [a.host, a.uptime].filter(Boolean).join(" · ") }))
    .concat(d.servers.map((s) => ({ name: s.name, up: s.up, meta: [s.host, s.ms != null ? s.ms + " ms" : "sin respuesta"].join(" · ") })));
  slots($("#d-srv"), 11, plainRow).forEach((li, i) => {
    const s = list[i];
    li.classList.toggle("empty", !s);
    if (!s) return;
    const st = s.up == null ? ["Sin dato", "st-idle"] : s.up ? ["Arriba", "st-go"] : ["Caído", "st-box"];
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
  listening(false);
  if (!text) { if (err) toast(err === "sin-voz" ? "La tablet no tiene el dictado de Google instalado" : "No te escuché, probá de nuevo", false); return; }
  sayQ.value = (sayQ.value + " " + text).trim();
  paintSay();
};
$("#mic").onclick = () => {
  if (sayQ.value.trim()) { sendSay(); return; }
  if (window.Cabina && window.Cabina.dictar) { listening(true); window.Cabina.dictar(); return; }
  if (window.Cabina) { toast("Actualizá Cabina para dictar: abrí el link del mail en la tablet", false); return; }
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R) { toast("Este navegador no puede dictar", false); return; }
  const r = new R();
  r.lang = "es-AR";
  r.onresult = (e) => window.onDictado(e.results[0][0].transcript);
  r.onerror = () => window.onDictado(null, "error");
  listening(true);
  r.start();
};
updateSay();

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
let fin = null, finPeriod = "month";
const money = (x, cur) => (x < 0 ? "−" : "") + (cur === "USD" ? "US$ " : "$ ") + num(Math.abs(x));
function moneyShort(x, cur) {
  const a = Math.abs(x), sym = cur === "USD" ? "US$ " : "$ ";
  const t = a >= 1e6 ? num(a / 1e6, 2) + " M" : num(a);
  return (x < 0 ? "−" : "") + sym + t;
}
const tot = (t) => (t ? { inc: t.income || 0, exp: (t.fixed || 0) + (t.variable || 0) } : null);
function finRow() {
  const li = document.createElement("li");
  li.innerHTML = '<span class="f-name"></span><span class="num"></span><span class="num"></span><b class="num"></b>';
  return li;
}
function renderFinance() {
  const d = fin;
  if (!d) return;
  if (d.configured === false) { $("#fin-upd").textContent = "Conectá tus finanzas en config.json (ver README)"; return; }
  if (!d.projects) { $("#fin-upd").textContent = d.error ? "La fuente no respondió" : ""; return; }
  const cur = d.currency;
  const rows = d.projects.map((p) => ({ name: p.name, t: tot(p[finPeriod]) }))
    .sort((a, b) => (b.t ? b.t.inc - b.t.exp : -Infinity) - (a.t ? a.t.inc - a.t.exp : -Infinity));
  let ti = 0, tg = 0;
  slots($("#fin-rows"), Math.max(8, rows.length), finRow).forEach((li, i) => {
    const r = rows[i];
    li.className = !r ? "empty" : r.t ? "" : "quiet";
    if (!r) return;
    $(".f-name", li).textContent = r.name;
    const [inc, exp, res] = li.querySelectorAll(".num");
    if (!r.t) { inc.textContent = exp.textContent = "—"; res.textContent = "Sin movimientos"; res.className = "num"; return; }
    ti += r.t.inc; tg += r.t.exp;
    inc.textContent = money(r.t.inc, cur);
    exp.textContent = money(-r.t.exp, cur);
    res.textContent = money(r.t.inc - r.t.exp, cur);
    res.className = "num " + (r.t.inc - r.t.exp >= 0 ? "up" : "down");
  });
  $("#fin-ti").textContent = money(ti, cur);
  $("#fin-tg").textContent = money(-tg, cur);
  const tr = $("#fin-tr");
  tr.textContent = money(ti - tg, cur);
  tr.className = "num " + (ti - tg >= 0 ? "up" : "down");
  // indicadores del flujo
  const months = d.months || [];
  let bal = d.opening || 0;
  months.forEach((m) => { bal += m.income - m.expenses; });
  const sum = (k) => d.projects.reduce((a, p) => { const t = tot(p[k]); return a + (t ? t.inc - t.exp : 0); }, 0);
  [["#fin-bal", bal], ["#fin-m", sum("month")], ["#fin-y", sum("year")]].forEach(([id, v]) => {
    const el = $(id);
    el.textContent = moneyShort(v, cur);
    el.className = "pl-v num " + (v >= 0 ? "" : "down");
  });
  $("#fin-upd").textContent = d.error ? "Sin actualizar · la fuente no respondió" : ago(d.ts).replace("hace ", "");
  drawFinance();
}
render.finance = (d) => { fin = d; renderFinance(); };
$$("[data-fp]").forEach((b) => {
  b.onclick = () => { finPeriod = b.dataset.fp; $$("[data-fp]").forEach((x) => x.classList.toggle("on", x === b)); renderFinance(); };
});
function drawFinance() {
  const cv = $("#fin-chart");
  if (!fin || !fin.months || !fin.months.length || !cv.offsetParent) return;
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const c = cv.getContext("2d");
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ms = fin.months, n = ms.length, bottom = h - 22, top = 8;
  let bal = fin.opening || 0;
  const bals = ms.map((m) => (bal += m.income - m.expenses));
  const hi = Math.max.apply(null, ms.map((m) => Math.max(m.income, m.expenses)).concat(bals, [1]));
  const lo = Math.min.apply(null, bals.concat([0]));
  const Y = (v) => bottom - ((v - lo) / (hi - lo || 1)) * (bottom - top);
  const slot = w / n, bw = Math.min(26, slot / 3);
  c.strokeStyle = "#4f493e"; c.lineWidth = 1;
  c.beginPath(); c.moveTo(0, Math.round(Y(0)) + 0.5); c.lineTo(w, Math.round(Y(0)) + 0.5); c.stroke();
  c.font = "500 12px Barlow, sans-serif"; c.textAlign = "center"; c.fillStyle = "#d2cbb9";
  ms.forEach((m, i) => {
    const x = slot * i + slot / 2;
    c.fillStyle = "#45e07a"; c.fillRect(x - bw - 2, Y(m.income), bw, Y(0) - Y(m.income));
    c.fillStyle = "#ff7b70"; c.fillRect(x + 2, Y(m.expenses), bw, Y(0) - Y(m.expenses));
    c.fillStyle = "#d2cbb9";
    c.fillText(new Date(m.month + "-15T12:00").toLocaleDateString("es-AR", { month: "short" }).replace(".", ""), x, h - 4);
  });
  c.beginPath();
  bals.forEach((b, i) => { const x = slot * i + slot / 2; i ? c.lineTo(x, Y(b)) : c.moveTo(x, Y(b)); });
  c.strokeStyle = "#ffd21f"; c.lineWidth = 2.5; c.lineJoin = "round"; c.stroke();
  bals.forEach((b, i) => { c.fillStyle = "#ffd21f"; c.beginPath(); c.arc(slot * i + slot / 2, Y(b), 3.5, 0, 6.2832); c.fill(); });
}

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
    usage: { five_hour: { pct: 42, resets: new Date(Date.now() + 2.5 * 36e5).toISOString() }, seven_day: { pct: 83, resets: new Date(Date.now() + 3 * 864e5).toISOString() } },
  });
  render.pc({ cpu: 23, ram: 61, ramGb: 19.6, ramTotal: 32, down: 840000, up: 52000, gpu: { load: 8, temp: 64, mem: 31, watts: 22 } });
  render.music({ active: true, app: "Spotify", title: "Tema de prueba", artist: "Artista", art: null, playing: true, dur: 651, start: t - 190, sp: { liked: true } });
  render["race.state"]({ on: qs.get("demo") === "race" });
  if (qs.get("demo") === "race") {
    show("estrategia");
    const pts = [];
    for (let i = 0; i < 300; i++) { const a = (i / 300) * 6.2832; pts.push([0.5 + 0.48 * Math.cos(a) * (1 + 0.25 * Math.sin(2 * a)), 0.3 + 0.28 * Math.sin(a)]); }
    render["race.track"]({ name: "Spa", pts, rec: 100 });
    const drv = (pos, num, name, gap, extra) => Object.assign({ pos, num, name, ir: 2140, lic: "A 3.21", gap, lap: 0, pit: false, me: false }, extra);
    render.race({
      hdr: { track: "Circuit de Spa-Francorchamps", type: "Race", lap: 7, laps: 20, pos: 6, last: 139.512, best: 138.904 },
      rel: [drv(3, 44, "Lucas Ferreyra", 3.4, { lap: 1 }), drv(4, 7, "Mateo Ríos", 1.9), drv(5, 21, "Sofía Albornoz", 0.6),
        drv(6, 18, "Vos", 0, { me: true }), drv(7, 3, "Diego Paz", 0.8), drv(8, 55, "Nico Vidal", 2.2, { pit: true }), drv(19, 9, "Tomás Ibarra", 4.1, { lap: -1 })],
      std: [], fuel: { fuel: 24.6, avg: 2.84, lapsLeft: 8.7, toGo: 13, need: 17.2 },
      tires: { LF: { t: 88, wear: 94 }, RF: { t: 92, wear: 91 }, LR: { t: 81, wear: 96 }, RR: { t: 84, wear: 95 } },
    });
    render["race.cars"]([[0.12, 0, 0], [0.31, 0, 0], [0.33, 0, 0], [0.35, 1, 0], [0.37, 0, 0], [0.4, 0, 1], [0.7, 0, 0]]);
  }
  if (qs.get("demo") === "crypto") { show("inversiones"); render.investments({ configured: true, refreshable: true, fx: { currency: "ARS", rate: 1750 }, total: 3966, invested: 5000, ch24: -367, ch24Pct: -8.5, ts: t - 120, assets: [
    { symbol: "BTC", qty: 0.03, value: 1581, price: 52713, ch24: -11.7, alloc: 39.9 }, { symbol: "SOL", qty: 15, value: 962, price: 64.13, ch24: -11.4, alloc: 24.2 },
    { symbol: "ETH", qty: 0.5, value: 758, price: 1516.9, ch24: 2.3, alloc: 19.1 }, { symbol: "LINK", qty: 80, value: 665, price: 8.31, ch24: -7.1, alloc: 16.8 }] }); }
  if (qs.get("demo") === "deploys") { show("deploys"); render.deploys({
    runs: [{ repo: "tienda", workflow: "Deploy", branch: "main", status: "completed", conclusion: "success", ts: t - 300 },
      { repo: "api", workflow: "CI", branch: "main", status: "completed", conclusion: "failure", ts: t - 4000 },
      { repo: "landing", workflow: "Build", branch: "dev", status: "in_progress", conclusion: null, ts: t - 30 }],
    servers: [{ name: "Mi web", host: "example.com", up: true, ms: 120, ts: t - 20 }] }); }
  render.weather({ temp: 24, text: "Parcialmente nublado", code: 2, day: true, max: 27, min: 15, rain: 10 });
  if (qs.get("demo") === "finance") { show("finanzas"); render.finance({ configured: true, currency: "ARS", period: "2026-12", ts: t - 60, opening: 250000,
    projects: [{ name: "Tienda online", month: { income: 820000, fixed: 210000, variable: 95000 }, year: { income: 7900000, fixed: 2400000, variable: 980000 } },
      { name: "App de turnos", month: { income: 410000, fixed: 120000, variable: 30000 }, year: { income: 3600000, fixed: 1300000, variable: 290000 } },
      { name: "Consultoría", month: { income: 300000, fixed: 0, variable: 45000 }, year: { income: 2950000, fixed: 0, variable: 410000 } },
      { name: "Blog", month: null, year: { income: 60000, fixed: 48000, variable: 0 } }],
    months: [["2026-07", 980000, 760000], ["2026-08", 1150000, 820000], ["2026-09", 1080000, 990000], ["2026-10", 1320000, 870000],
      ["2026-11", 1410000, 905000], ["2026-12", 1530000, 500000]].map(([month, income, expenses]) => ({ month, income, expenses })) }); }
  if (qs.get("demo") === "perm") render.alerts({ perm: [{ id: "x", project: "api", tool: "Bash", detail: "$ npm run deploy -- --prod", ts: t - 25, wait: 110, choices: { kind: "perm", always: ["Sí, y no volver a preguntar por Bash(npm run deploy:*)"] } }], toasts: [] });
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
