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

  // Store entries without compression. PNG is already compressed, and the CSV is small.
  function makeZip(entries) {
    const encoder = new TextEncoder();
    const parts = [];
    const directory = [];
    let offset = 0, directorySize = 0;
    for (const { name, bytes } of entries) {
      const file = encoder.encode(name);
      let crc = -1;
      for (const byte of bytes) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
      }
      crc = ~crc;
      const local = new DataView(new ArrayBuffer(30));
      const central = new DataView(new ArrayBuffer(46));
      const u16 = (view, p, value) => view.setUint16(p, value, true);
      const u32 = (view, p, value) => view.setUint32(p, value, true);
      u32(local, 0, 0x04034b50);
      u16(local, 4, 20); u16(local, 6, 0x800); u16(local, 12, 0x21);
      u32(local, 14, crc); u32(local, 18, bytes.length); u32(local, 22, bytes.length);
      u16(local, 26, file.length);
      u32(central, 0, 0x02014b50);
      u16(central, 4, 20); u16(central, 6, 20); u16(central, 8, 0x800); u16(central, 14, 0x21);
      u32(central, 16, crc); u32(central, 20, bytes.length); u32(central, 24, bytes.length);
      u16(central, 28, file.length); u32(central, 42, offset);
      parts.push(local.buffer, file, bytes);
      directory.push(central.buffer, file);
      offset += local.byteLength + file.length + bytes.length;
      directorySize += central.byteLength + file.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...parts, ...directory, end.buffer], { type: 'application/zip' });
  }

  function buildBundle(points, view, pngBytes) {
    const base = filename(view).replace(/\.csv$/, '');
    return {
      filename: base + '.zip',
      blob: makeZip([
        { name: base + '.png', bytes: pngBytes },
        { name: base + '.csv', bytes: new TextEncoder().encode(buildCsv(points, view)) },
      ]),
    };
  }

  const api = { buildCsv, filename, buildBundle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HevyChartExport = api;
})(globalThis);
