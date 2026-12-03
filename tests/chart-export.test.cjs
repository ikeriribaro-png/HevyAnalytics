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

test('packs the PNG and filtered CSV together as a readable ZIP', async () => {
  const { buildBundle } = require('../chart-export.js');
  const { spawnSync } = require('node:child_process');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jf5cAAAAASUVORK5CYII=', 'base64');
  const view = { ...general, filterValue: 'Press de Banca (Barra)' };
  const points = [{ label: '2 mar', value: 95, sessions: [{}], lastSession: { date_day: '2026-03-02' } }];
  const bundle = buildBundle(points, view, png);
  const base = bundle.filename.replace(/\.zip$/, '');
  assert.equal(bundle.filename, 'hevy-grafica-volume-press-de-banca-barra-session.zip');
  assert.equal(bundle.blob.type, 'application/zip');
  const check = spawnSync('python3', ['-c', `import io, sys, zipfile
base=sys.argv[1]
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.namelist()==[base+'.png',base+'.csv']
    assert archive.testzip() is None
    assert archive.read(base+'.png').startswith(b'\\x89PNG\\r\\n\\x1a\\n')
    sys.stdout.buffer.write(archive.read(base+'.csv'))
`, base], { input: Buffer.from(await bundle.blob.arrayBuffer()) });
  assert.equal(check.status, 0, check.stderr.toString());
  assert.equal(check.stdout.toString('utf8'), buildCsv(points, view));
});
