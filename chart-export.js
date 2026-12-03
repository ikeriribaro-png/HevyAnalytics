/* CSV export for the main chart. The input is the chart's displayed points, not the import. */
(function (root) {
  'use strict';

  const header = [
    'indice', 'periodo', 'fecha_hora_local', 'etiqueta', 'valor', 'unidad', 'metrica', 'descripcion_metrica',
    'agrupacion', 'calculo', 'tipo_filtro', 'filtro', 'desde_inclusive', 'hasta_inclusive',
    'modo', 'series_musculares', 'sesiones',
  ];

  function cell(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
    let text = String(value ?? '');
    // Imported labels can contain spreadsheet formula syntax. Keep them literal.
    if (/^[\t\r\n]|^[\s\uFEFF]*[=+\-@＝＋－＠]/u.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function buildCsv(points, view) {
    const group = { session: 'sesión', week: 'semana', month: 'mes', year: 'año' }[view.frequency];
    const filterType = { muscle: 'músculo', exercise: 'ejercicio', routine: 'rutina' };
    const filtered = view.filterValue !== 'ALL' && Object.hasOwn(filterType, view.filterType);
    const calculation = view.frequency === 'session' ? 'valor por sesión'
      : ['best_orm', 'best_weight'].includes(view.metric) ? 'máximo de las sesiones'
      : view.metric === 'sum_orm' ? 'media de sesiones con valor positivo'
      : 'suma de las sesiones';
    const rows = points.map((point, index) => {
      const session = view.frequency === 'session' ? point.lastSession : null;
      return [
        index + 1, session ? session.date_day : point.key, session?.date_iso?.replace(' ', 'T'), point.label,
        Number.isFinite(point.value) ? point.value : '', view.unit, view.metric, view.metricLabel,
        group, calculation, filtered ? filterType[view.filterType] : 'general',
        filtered ? view.filterValue : 'Todo', view.start, view.end,
        view.mode === 'balanced' ? 'equilibrado' : 'bruto',
        filtered && view.filterType === 'muscle' ? (view.fractional ? 'fraccionarias (0.5x)' : 'directas (1x)') : '',
        point.sessions.length,
      ].map(cell).join(',');
    });
    return '\uFEFF' + [header.join(','), ...rows].join('\r\n') + '\r\n';
  }

  function filename(view) {
    const filter = view.filterValue === 'ALL' ? 'general' : view.filterValue;
    const slug = [view.metric, filter, view.frequency].join('-').normalize('NFD')
      .replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
    return `hevy-grafica-${slug || 'datos'}.csv`;
  }

  const api = { buildCsv, filename };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HevyChartExport = api;
})(globalThis);
