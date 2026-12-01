import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../', import.meta.url));
const csv = [
  'title,start_time,exercise_title,set_index,weight_kg,reps',
  'Full Body,"28 dic 2026, 18:00",Bench Press (Barbell),0,50,8',
  'Full Body,"28 dic 2026, 18:00",Squat (Barbell),1,60,5',
  'Push,"3 Jan 2027, 18:00",Bench Press (Barbell),0,50,10',
  'Push,"4 Jan 2027, 18:00",Bench Press (Barbell),0,60,6',
].join('\n') + '\n';

function runScript(path, context) {
  vm.runInContext(readFileSync(join(root, path), 'utf8'), context, { filename: path });
}

const browser = vm.createContext({ window: {} });
runScript('hevy-core.js', browser);
const parseCsv = browser.window.HevyCore.parseCsv;
const client = JSON.parse(JSON.stringify(parseCsv(csv)));

const invalidDates = 'Inválido,"31 feb 2027, 18:00",Bench Press (Barbell),0,40,8\n'
  + 'Sin fecha,,Bench Press (Barbell),0,40,8\n';
const partial = parseCsv(csv + invalidDates);
assert.equal(partial.sessions.length, 3);
assert.equal(partial.skipped_rows, 2);
assert.throws(() => parseCsv(csv + '"comillas sin cerrar'), /comillas sin cerrar/);
assert.throws(() => parseCsv('columna\nvalor'), /faltan las columnas/);

const temporary = mkdtempSync(join(tmpdir(), 'hevy-parity-'));
let server;
try {
  const fixture = join(temporary, 'synthetic.csv');
  writeFileSync(fixture, csv);
  server = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sys, server
success, message = server.load_and_parse_csv(sys.argv[1])
assert success, message
print(json.dumps(server.CACHE))
`, fixture], { cwd: root, encoding: 'utf8' }));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}

const metrics = ({ sessions }) => sessions.map(session => ({
  day: session.date_day,
  volume: session.total_volume,
  balancedVolume: session.balanced_total_volume,
  bestOrm: session.exercise_max_orm,
  fractionalSets: session.muscle_sets_fractional,
}));
assert.deepEqual(metrics(client), metrics(server));
assert.deepEqual(metrics(client).map(session => session.volume), [700, 500, 360]);
assert.equal(metrics(client)[0].bestOrm['Bench Press (Barbell)'], 63.3);
assert.ok(Object.values(metrics(client)[0].fractionalSets).some(value => !Number.isInteger(value)));

function dashboardContext(script, sessions, values = {}) {
  const context = vm.createContext({
    document: { addEventListener() {} }, window: {}, sessions, ...values,
  });
  runScript(script, context);
  return context;
}

function chartPoints(script, sessions, frequency, metric) {
  const context = dashboardContext(script, sessions, { frequency, metric });
  const points = vm.runInContext(`
    filteredSessions = sessions;
    chartFrequency = frequency;
    activeMetric = metric;
    buildChartSeries().map(({ key, value }) => [key, value]);
  `, context);
  return JSON.parse(JSON.stringify(points));
}

for (const [frequency, volume, bestOrm] of [
  ['week', [['2026-12-28', 1200], ['2027-01-04', 360]], [['2026-12-28', 70], ['2027-01-04', 72]]],
  ['month', [['2026-12', 700], ['2027-01', 860]], [['2026-12', 70], ['2027-01', 72]]],
]) {
  for (const [script, data] of [['app.js', client], ['static/app.js', server]]) {
    assert.deepEqual(chartPoints(script, data.sessions, frequency, 'volume'), volume);
    assert.deepEqual(chartPoints(script, data.sessions, frequency, 'best_orm'), bestOrm);
  }
}

for (const [script, data] of [['app.js', client], ['static/app.js', server]]) {
  const nodes = {};
  const context = dashboardContext(script, data.sessions, {
    document: { addEventListener() {}, getElementById: id => nodes[id] ??= {} },
  });
  vm.runInContext(`
    filteredSessions = sessions.slice(1);
    previousPeriodSessions = sessions.slice(0, 1);
    updateKPIs();
  `, context);
  assert.equal(nodes.kpiVolume.textContent, '860 kg');
  assert.equal(nodes.kpiVolumeSub.textContent, 'Promedio por sesión: 430 kg');
  assert.match(nodes.kpiAvgVolumePrevious.textContent, /700 kg.*38,6/);
  vm.runInContext('previousPeriodSessions = []; updateKPIs();', context);
  assert.equal(nodes.kpiAvgVolumePrevious.textContent, 'Promedio anterior: —');
}

for (const script of ['app.js', 'static/app.js']) {
  const toast = { hidden: true, children: [], dataset: {} };
  toast.replaceChildren = (...children) => { toast.children = children; };
  const timers = new Map();
  let nextTimer = 0;
  const context = dashboardContext(script, [], {
    document: {
      addEventListener() {},
      getElementById: () => toast,
      createElement: () => ({ setAttribute() {} }),
    },
    setTimeout: (callback, duration) => {
      timers.set(++nextTimer, { callback, duration });
      return nextTimer;
    },
    clearTimeout: id => timers.delete(id),
  });
  vm.runInContext("showToast('CSV importado')", context);
  assert.equal(toast.hidden, false);
  assert.equal(toast.dataset.kind, 'success');
  assert.equal(timers.get(1).duration, 2000);
  timers.get(1).callback();
  assert.equal(toast.hidden, true);
  assert.equal(toast.children.length, 0);

  vm.runInContext("showToast('CSV importado'); showToast('<b>Error</b>', true)", context);
  assert.equal(timers.has(2), false);
  assert.equal(timers.get(3).duration, 2800);
  assert.equal(toast.hidden, false);
  assert.equal(toast.dataset.kind, 'error');
  assert.equal(toast.children[1].textContent, '<b>Error</b>');
  timers.get(3).callback();
  assert.equal(toast.hidden, true);
  assert.equal(toast.children.length, 0);
}

console.log('CSV validation, per-session calculations, period averages, charts and notifications passed.');
