# Hevy Analytics

Dashboard web para analizar tu export de [Hevy](https://www.hevyapp.com/): volumen, 1RM estimado,
récords personales, desglose por grupo muscular y rutina, series fraccionarias y comparación entre periodos.

**Demo online:** https://ikeriribaro-png.github.io/HevyAnalytics/

## Privacidad

Todo se calcula **en tu navegador**. El CSV no se sube a ningún servidor y no hay backend.
(Solo se cargan Tailwind, Chart.js y Font Awesome desde CDN.)

## Uso

1. En la app de Hevy: *Perfil → Ajustes → Exportar e importar datos → Exportar entrenamientos*.
2. Abre la web y pulsa **Importar CSV**. Si el navegador integrado de Instagram no abre el selector, usa **Abrir en el navegador** desde su menú o copia el enlace desde el aviso de la página.

En la gráfica principal, pulsa **Exportar gráfica y datos** para descargar un ZIP con una imagen PNG de la gráfica y un CSV de los puntos mostrados, con la métrica, su unidad y los filtros activos. Funciona tanto con la vista general como con filtros de ejercicio, músculo o rutina y con cualquier agrupación. Puedes adjuntar el archivo a una IA o abrirlo en Excel con **Datos → Desde texto/CSV** (delimitador: coma). No incluye notas ni el historial original.

Los datos no se guardan: si recargas la página, hay que volver a subir el CSV.

## Ejecutarlo en local

No hace falta instalar nada. Abre `index.html` en el navegador, o si prefieres un servidor:

```bash
python3 -m http.server 8000
```

y entra en <http://localhost:8000>.

## Publicarlo con GitHub Pages

En el repositorio: *Settings → Pages → Build and deployment → Source: Deploy from a branch →
Branch: `main` / `(root)` → Save*. En un minuto estará en `https://<usuario>.github.io/<repo>/`.

## Notas

- Las fechas del export se interpretan con meses en español e inglés (`25 nov 2026, 16:57` / `25 Nov 2026, 16:57`). Para otros idiomas, añade los meses en `MONTHS` de `hevy-core.js`.
- Ambas versiones del panel usan `static/exercise-catalog.js` para reconocer 450 plantillas de Hevy y sus grupos musculares principales y secundarios. El catálogo incluye nombres alternativos de exportaciones anteriores. Los nombres desconocidos aparecen como «Otro». [Biblioteca de ejercicios de Hevy](https://www.hevyapp.com/features/exercise-library)
- Los nombres en español reconocidos se agrupan con sus equivalentes en inglés para compartir historial y récords. Los CSV también admiten cabeceras habituales en español, punto y coma como separador y coma decimal.
- La interfaz está en español.

## Estructura

```
index.html     interfaz
app.js         gráficos y UI
hevy-core.js   lectura del CSV y cálculo de métricas (en el navegador)
style.css
```

## Licencia

MIT
