// Pasa el estado del anuncio al agente de Cabina (solo en esta PC) y devuelve si pediste saltarlo.
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  fetch("http://127.0.0.1:47800/api/yt", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(msg),
  })
    .then((r) => r.json())
    .then(reply)
    .catch(() => reply(null));
  return true; // respuesta asincrónica
});
