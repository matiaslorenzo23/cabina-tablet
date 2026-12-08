// Cabina: informa si YouTube muestra un anuncio y toca "Omitir" cuando lo pedís desde la tablet.
// No bloquea nada: solo hace el clic que harías vos, cuando YouTube ya deja omitir.
// También informa lo que sigue (título, canal y miniatura), para la tira "Sigue" de la pestaña Música.
const SKIP = ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button";
let last = "", quiet = 0;

// Lo que sigue: si hay playlist o mix, los de después del que suena; si no, los sugeridos del costado.
// Los selectores son los de YouTube en diciembre de 2026: si cambia el diseño, la tira queda vacía y nada más.
function upNext() {
  const txt = (el) => (el ? (el.getAttribute("title") || el.textContent).trim() : "");
  const item = (el, name, sub) => {
    const a = el.querySelector('a[href*="watch?v="]'), id = a && new URL(a.href).searchParams.get("v");
    return id && name ? { name, sub, img: "https://i.ytimg.com/vi/" + id + "/mqdefault.jpg" } : null;
  };
  const pl = Array.from(document.querySelectorAll("ytd-playlist-panel-video-renderer"));
  const list = pl.length
    ? pl.slice(pl.findIndex((el) => el.hasAttribute("selected")) + 1)
      .map((el) => item(el, txt(el.querySelector("#video-title")), txt(el.querySelector("#byline"))))
    : Array.from(document.querySelectorAll("ytd-watch-next-secondary-results-renderer yt-lockup-view-model"))
      .map((el) => item(el, txt(el.querySelector("h3")), txt(el.querySelector('[class*="MetadataRow"]'))));
  return list.filter(Boolean).slice(0, 5);
}

function skip(btn) {
  btn.click();
  setTimeout(() => {
    // si YouTube ignoró el clic, se adelanta el anuncio hasta el final (solo si ya se podía omitir)
    const p = document.querySelector("#movie_player");
    const v = document.querySelector("video");
    if (p && p.classList.contains("ad-showing") && v && isFinite(v.duration)) v.currentTime = v.duration;
  }, 700);
}

setInterval(() => {
  const p = document.querySelector("#movie_player, .html5-video-player");
  const ad = !!(p && p.classList.contains("ad-showing"));
  const btn = document.querySelector(SKIP);
  const skippable = ad && !!(btn && btn.offsetParent !== null);
  // null: esta pestaña no está sonando (otra puede estarlo), así que no pisa la lista
  const v = document.querySelector("video");
  const next = location.pathname === "/watch" && v && !v.paused ? upNext() : null;
  const state = ad + "|" + skippable + "|" + JSON.stringify(next);
  // sin anuncio: avisa cuando cambia algo y, mientras suena, cada 5 s para que Cabina sepa que la lista sigue vigente
  if (!ad && state === last && (!next || ++quiet < 7)) return;
  last = state;
  quiet = 0;
  chrome.runtime.sendMessage({ ad, skippable, next }, (res) => {
    if (chrome.runtime.lastError) return;
    if (res && res.skip && skippable) skip(btn);
  });
}, 700);
