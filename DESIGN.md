# Cabina — sistema visual "pit board"

Tablet Android vieja, 1024×768 apaisada, siempre encendida al lado de la PC. Cada dato es una placa que se lee en medio segundo, como el cartel de boxes desde el auto.

## Color (`ui/app.css` :root)
| Token | Valor | Uso |
|---|---|---|
| `--board` | #000000 | Fondo (tablero negro mate) |
| `--board-2` | #1b1915 | Fila elegida, tarjetas sobre el tablero |
| `--rail` | #4a443a | Rieles: bordes de 1 px, separadores, marcas de 10 % |
| `--plate` / `--bone` | #fff8ec | Placas de métricas y texto principal |
| `--ink` / `--ink-2` | #000000 / #3a362e | Texto sobre placa |
| `--bone-2` | #d2cbb9 | Texto secundario sobre tablero |
| `--signal` | #ffd21f | Barra de pestañas, progreso, avisos, límite ≥ 80 % |
| `--box` | #ff3b30 | Solo permisos y límite ≥ 95 % |
| `--go` | #45e07a | Estado "trabaja", deploy OK, servidor arriba, subas, botón Permitir |
| `--down` | #ff7b70 | Bajas de precio, auto una vuelta adelante (iRacing). Azul #9cc4ff: una vuelta atrás |

Contraste alto a propósito: las pantallas de las tablets viejas son oscuras y de poca definición. La app pone el brillo al máximo.

## Tipografía (servida desde `ui/fonts/`)
- Barlow Condensed 600: números, pestañas, títulos de panel, placas de estado (mayúsculas, +0,05–0,07 em).
- Barlow 500: texto de interfaz (nada en 400: en esta pantalla se lee borroso). Mono del sistema solo para comandos.
- Escala: hora 150 px · métrica grande 132 px · métrica 46 px · título de pestaña 22 px · texto 16–17 px · meta 13 px.

## Componentes
- **Placa de estado** (92×28): llena = trabaja (verde) / permiso (rojo); contorno = espera; punteada = quieto. Se lee sin color.
- **Riel de límite**: el largo de la placa es el valor; las marcas de 10 % y el riel vacío quedan a la vista.
- **Panel**: borde de 1 px `--rail`, radio 6 px, encabezado con regla inferior. Las ranuras vacías se ven como rieles punteados.
- **Permiso**: cabecera roja con proyecto, comando en mono, barra de tiempo amarilla. Denegar (contorno) y Permitir (verde) quedan separados por espacio.
- **Aviso**: placa amarilla arriba a la derecha, 7 s, con tono.

## Movimiento
Un solo movimiento propio: cuando un valor discreto cambia (estado de sesión, aviso), la placa nueva sube a su ranura (220 ms, `cubic-bezier(.16,1,.3,1)`). Las métricas continuas no se animan. Respeta `prefers-reduced-motion`.

## Rendimiento (tablet vieja)
Sin blur, backdrop-filter ni sombras animadas. Canvas para los gráficos, solo los de la pestaña visible. Lovely se carga solo mientras su pestaña está abierta.
