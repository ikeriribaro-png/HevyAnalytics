const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCsv, filename } = require('../chart-export.js');

const general = {
  frequency: 'session', metric: 'volume', metricLabel: 'Volumen (kg)', unit: 'kg',
  mode: 'raw', filterType: 'exercise', filterValue: 'ALL', start: '2026-03-01', end: '2026-03-10',
};

test('exports one chart point per row, retaining same-day sessions and numeric precision', () => {
  const points = [0, 123.45].map((value, i) => ({
    label: "2 mar '26", key: '2026-03-02_' + i, value, sessions: [{}],
    lastSession: { date_day: '2026-03-02', date_iso: '2026-03-02 ' + ['08:01','19:15'][i], description: 'private' },
  }));
  const csv = buildCsv(points, general);
  assert.equal(csv[0], '\uFEFF');
  const [head, early, late, tail] = csv.trimStart().split('\r\n');
  assert.match(head, /^indice,periodo,fecha_hora_local/);
  assert.match(early, /^1,"2026-03-02","2026-03-02T08:01","2 mar '26",0,"kg"/);
  assert.match(late, /^2,"2026-03-02","2026-03-02T19:15","2 mar '26",123\.45,"kg"/);
  assert.match(late, /"general","Todo","2026-03-01","2026-03-10","bruto","",1$/);
  assert.equal(tail, '');
  assert.ok(!csv.includes('private'));
});

test('exports a filtered bucket with its displayed maximum, unit and session count', () => {
  const point = { key: '2026-03', label: "mar '26", value: 95, sessions: [{}, {}] };
  const view = { ...general, frequency: 'month', filterValue: 'Press de Banca (Barra)', metric: 'best_orm',
    metricLabel: 'Mejor 1RM Eq. (kg eq.)', unit: 'kg eq.', mode: 'balanced' };
  const row = buildCsv([point], view).split('\r\n')[1];
  assert.match(row, /^1,"2026-03","","mar '26",95,"kg eq\."/);
  assert.match(row, /"mes","máximo de las sesiones","ejercicio","Press de Banca \(Barra\)"/);
  assert.match(row, /"equilibrado","",2$/);
  assert.equal(filename(view), 'hevy-grafica-best-orm-press-de-banca-barra-month.csv');
});

test('escapes commas, quotes and spreadsheet formulas in a selected name', () => {
  const view = { ...general, filterType: 'routine', filterValue: '  =SUM(1,2) "Test"' };
  const csv = buildCsv([{label:'date', value:1, sessions:[{}]}], view);
  assert.ok(csv.includes(`"'  =SUM(1,2) ""Test"""`));
  assert.doesNotMatch(filename(view), /[ =,"()]/);
});
