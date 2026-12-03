// Cabina: informa si YouTube muestra un anuncio y toca "Omitir" cuando lo pedís desde la tablet.
// No bloquea nada: solo hace el clic que harías vos, cuando YouTube ya deja omitir.
const SKIP = ".ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-container button";
let last = "";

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
  const state = ad + "|" + skippable;
  if (!ad && state === last) return; // sin anuncio: solo avisa cuando cambia
  last = state;
  chrome.runtime.sendMessage({ ad, skippable }, (res) => {
    if (chrome.runtime.lastError) return;
    if (res && res.skip && skippable) skip(btn);
  });
}, 700);
