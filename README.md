# Cabina

**Convertí una tablet Android vieja en un panel al lado de tu PC**: tus sesiones de Claude Code (con permisos y dictado por voz), música con Spotify y YouTube, inversiones, finanzas de tus proyectos, deploys y servidores, y tableros para iRacing.

*Turn an old Android tablet into a desk panel for your Windows PC: Claude Code sessions (approve permissions, talk to Claude by voice), music, investments, project finances, deploys, servers and iRacing dashboards. Spanish UI, MIT licensed, made to be forked.*

![Inicio](docs/inicio.png)

Es software libre (licencia MIT): bajalo, cambialo y adaptalo como quieras. No trae ningún dato de nadie: cada uno conecta sus propias fuentes en un archivo de configuración local.

## Qué tiene

| Pestaña | Qué muestra |
|---|---|
| **Inicio** | Hora, clima, lo que suena (con volumen, Me gusta, Radio y Aleatorio de Spotify), sesiones de Claude Code y su límite de uso, CPU / GPU / RAM / red (tocando Red mide la velocidad de internet) |
| **Teclas** | Abren tus proyectos en Claude Code y tus apps; silenciar el micrófono, captura, bloquear y no dormir. Con iRacing abierto, las que abren ventanas se apagan |
| **Claude** | Tus sesiones de Claude Code en vivo, su conversación, y un campo con micrófono para dictarle o escribirle |
| **Deploys** | Última ejecución de GitHub Actions de tus repos, salud de tus servidores y, si tenés un VPS con Docker, sus apps, usuarios activos, CPU y RAM |
| **Música** | Buscador de YouTube (pone el primer resultado), ventana de Spotify con tus playlists y buscador, mezclador de volumen por app |
| **Inversiones** | Total, variación del día, gráfico, cada activo con su parte del portafolio y resultado; opcional, compras periódicas (DCA) |
| **Finanzas** | Estado de resultados por proyecto (mes y año) y flujo de fondos con saldo |
| **Estrategia** | iRacing: relativos, puestos, mapa en vivo (se graba con tu primera vuelta), combustible y diferencia con el rival o con la mejor vuelta. Tocando la pantalla pasa a la vista Qualy (tabla de tiempos) |
| **Carrera** | El tablero de SimHub (por ejemplo, Lovely Dashboard) dentro de Cabina |

Además: cuando Claude Code pide un permiso o te hace una pregunta, la tablet suena y muestra **las mismas opciones que la terminal**. Avisa cuando falla un deploy, se cae un servidor o Claude termina. Y salta a Carrera sola cuando abrís iRacing.

| | | |
|---|---|---|
| ![Claude](docs/claude.png) | ![Permiso](docs/permiso.png) | ![Inversiones](docs/inversiones.png) |
| ![Finanzas](docs/finanzas.png) | ![Estrategia](docs/estrategia.png) | ![Deploys](docs/deploys.png) |

## Cómo funciona

```
PC con Windows                                    Tablet Android
agent/cabina.py  ── WebSocket (red local) ──►    app "Cabina" (pantalla de inicio)
  junta los datos y los empuja                     muestra ui/ (HTML/CSS/JS puro)
  solo cuando cambian                              y se reconecta sola
```

- **agent/**: un programa en Python que corre en segundo plano en la PC. Cada `mod_*.py` es una fuente de datos.
- **ui/**: la interfaz, sin frameworks (pensada para tablets viejas). La sirve el agente; si cambiás un archivo, la tablet se recarga sola.
- **android/**: una app mínima (17 KB) que funciona como pantalla de inicio: arranca sola al prender la tablet, encuentra la PC en la red y se empareja con un código.
- **brave-ext/**: extensión opcional para saltar anuncios de YouTube desde la tablet y ver lo que sigue en Música.

## Instalación

Necesitás Windows 10/11 con [Python 3.11+](https://www.python.org/downloads/) y una tablet Android 5 o más nueva con el WebView actualizado (desde Play Store: *Android System WebView* o *Chrome*), las dos en la misma red Wi-Fi.

```powershell
git clone https://github.com/<tu-usuario>/cabina-tablet.git
cd cabina-tablet
powershell -ExecutionPolicy Bypass -File install.ps1               # agregá -ClaudeHooks para conectar Claude Code
```

El instalador crea el entorno de Python, deja el agente arrancando con Windows y te dice la dirección para bajar la app. Después, en la tablet:

1. Abrí `http://<ip-de-tu-pc>:47800/ui/cabina.apk` e instalala.
2. Abrí **Cabina**: muestra un código de 4 números. Aceptalo en la PC en `http://127.0.0.1:47800/admin`.
3. Tocá el botón Inicio de la tablet y elegí **Cabina → Siempre**. Para salir a Android está el botón **Salir**.

La primera vez, Windows pregunta si deja pasar a Python por el firewall: permitilo en redes privadas.

## Configuración

Todo lo tuyo va en `%LOCALAPPDATA%\cabina\config.json`, fuera del repo. Copiá de [`config.example.json`](config.example.json) solo las secciones que quieras y reiniciá el agente (o la PC). Lo que no configures, no se muestra.

| Sección | Para qué |
|---|---|
| `weather` | Clima. Con `lat`/`lon` usa [Open-Meteo](https://open-meteo.com) (sin clave). Con `url` + `fields` lee tu propia estación o cualquier API JSON (`fields` dice dónde está cada dato, con puntos: `"actual.temp"`). |
| `investments` | Con `holdings` cargás tus tenencias a mano y los precios salen de CoinGecko. Con `command` corrés tu propio programa, que imprime una línea JSON (formato en [`agent/mod_investments.py`](agent/mod_investments.py)). `refresh_command` es lo que corre el botón Actualizar. |
| `finance` | Un `command` que imprime tu estado de resultados por proyecto y tu flujo de fondos (formato en [`agent/mod_finance.py`](agent/mod_finance.py)). Sirve cualquier fuente: tu sistema, una planilla exportada, una base de datos. |
| `analyst` | Un `command` para chatear con tu analista de inversiones desde Inversiones (botón debajo de Activos): modos `historial` y `preguntar`, formato en [`agent/mod_analyst.py`](agent/mod_analyst.py). Sin esto, el botón no aparece. |
| `github` | Usa tu sesión de [GitHub CLI](https://cli.github.com) (`gh auth login`). `days`: cuántos días hacia atrás mirar repos con movimiento (tuyos y de tus organizaciones). Con `runner` (la carpeta de un runner propio en esta PC) muestra su cola: lo que espera o corre y si el runner está conectado. |
| `servers` | Webs a vigilar: `{"name", "url"}`. |
| `vps` | Un VPS con Docker, por SSH y solo lectura: apps de `apps_dir` (con el dominio de su Caddyfile), conexiones, CPU y RAM. Con `stats` lee el medidor de usuarios activos que publique cada app (`activeNow`, `activeToday`, `activeMonth`), usando una clave que se lee y se usa en el VPS. Con `site_visits` cuenta visitas desde el log de acceso del proxy. Con `deploy_script` (por ejemplo `deploy.sh`), una app sale "Deployando" mientras corre `deploy.sh <app>` en el VPS. |
| `spotify` | El `client_id` de una app tuya de [Spotify for Developers](https://developer.spotify.com/dashboard) con Redirect URI `http://127.0.0.1:47800/spotify/callback`. Después abrí `http://127.0.0.1:47800/spotify/login` en la PC. Para poner temas, Spotify exige Premium. |
| `teclas` | La pestaña Teclas. `proyectos`: abre Claude Code en esa carpeta (`wt -d <dir> claude`). `apps`: lo que abre cada tecla (un `.exe`, un link como `steam://` o `shell:AppsFolder\<AppID>`; el AppID sale de `Get-StartApps` en PowerShell). La tablet solo manda el número de tecla. Los controles de la PC (micrófono, captura, bloquear, no dormir) están siempre. |

### Opcionales

- **Claude Code**: `install.ps1 -ClaudeHooks` agrega dos hooks (hace una copia de tu configuración antes). Con eso, los permisos y las preguntas de Claude llegan a la tablet, y lo que dictás le llega a Claude cuando termina su turno. Si estás en la PC, la tablet espera 25 segundos y la pregunta sigue en la terminal; nunca se aprueba nada solo. Para sacarlos: `python agent\setup_hooks.py --quitar`.
- **Anuncios y cola de YouTube**: en Brave o Chrome, `brave://extensions` → *Modo de desarrollador* → *Cargar sin empaquetar* → carpeta `brave-ext`. Solo toca "Omitir" cuando lo pedís y YouTube ya lo permite. Sin la extensión, la tira "Sigue" de Música solo aparece con Spotify.
- **iRacing**: Estrategia funciona sola. Para Carrera instalá [SimHub](https://www.simhubdash.com) y el tablero que quieras (por ejemplo [Lovely Dashboard](https://github.com/Lovely-Sim-Racing/lovely-dashboard)).
- **Radio de Spotify**: arma una radio del mismo estilo con la API pública de [Deezer](https://developers.deezer.com/api) (solo se le manda el nombre del artista), porque Spotify ya no da recomendaciones a apps nuevas.

## Privacidad y seguridad

- Todo corre en tu red. La tablet tiene que emparejarse con un código que aceptás en la PC; sin eso no ve nada.
- Las claves (GitHub, Spotify, tu VPS) quedan en tu PC y nunca pasan a la tablet.
- Servicios externos que usa, solo si los configurás: Open-Meteo, CoinGecko, GitHub, Spotify, Deezer, YouTube, y los que vos pongas en tu configuración.
- El registro del agente queda en `%LOCALAPPDATA%\cabina\cabina.log`.

## Personalizarla

Está hecha para cambiarla. Para sumar una pestaña nueva:

1. Creá `agent/mod_algo.py` con una función `async def run(hub)` que llame a `hub.publish("algo", datos)` cuando cambie algo. `hub.publish` solo manda si los datos cambiaron, y solo a quien mira esa pestaña.
2. Sumalo en `agent/cabina.py`, en el `asyncio.gather(...)`. Si la pestaña manda órdenes (botones), registrá `hub.handlers["algo"] = mod_algo.command`.
3. En `ui/index.html` agregá un `<section id="tab-algo" class="tab">` y su botón en la barra (`<button data-tab="algo">`).
4. En `ui/app.js` agregá `algo: ["algo"]` en `TOPICS` y una función `render.algo = (d) => { ... }`. Para mandar una orden: `cmd("algo", "accion", {...})`.

Para ver la interfaz con datos de muestra en el navegador: `http://127.0.0.1:47800/?demo=1` (también `demo=conv`, `perm`, `crypto`, `finance`, `race`, `deploys`). El sistema visual está en [DESIGN.md](DESIGN.md).

### Compilar la app de Android

`android/build.ps1` la compila sin Gradle. Necesita un JDK 17+ y el Android SDK con build-tools y una plataforma 34+ (usa `JAVA_HOME` y `ANDROID_HOME`). Firma con una clave propia que crea la primera vez en `%LOCALAPPDATA%\cabina\cabina.keystore`.

## Licencia

[MIT](LICENSE). Las fuentes Barlow son de The Barlow Project Authors, bajo la SIL Open Font License 1.1 ([ui/fonts/OFL.txt](ui/fonts/OFL.txt)).
