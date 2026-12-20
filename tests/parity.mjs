import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

process.env.TZ ||= 'Europe/Madrid';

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
runScript('static/exercise-catalog.js', browser);
runScript('hevy-core.js', browser);
const parseCsv = browser.window.HevyCore.parseCsv;
const client = JSON.parse(JSON.stringify(parseCsv(csv)));

const catalog = browser.window.HevyExerciseCatalog;
const newAliases = [
  ["Elevación de Gemelos de Pie (Mancuerna)", "Standing Calf Raise (Dumbbell)"],
  ["Curl por detrás de la espalda (Polea)", "Behind the Back Curl (Cable)"],
  ["Elevación de Gemelos a Una Pierna (Macuerna)", "Single Leg Standing Calf Raise (Dumbbell)"],
  ["Press de Banca Inclinado (Máquina Smith)", "Incline Bench Press (Smith Machine)"],
  ["Remo Sentado con Cable", "Seated Cable Row - Bar Grip"],
  ["Tríceps con Polea", "Triceps Pushdown"],
  ['Extensiones a Una Pierna', 'Single Leg Extensions'],
  ['Peso Muerto Rumano (Máquina Smith)', 'Romanian Deadlift (Smith Machine)'],
  ['Remo Sentado con Agarre en V (Cable)', 'Seated Cable Row - V Grip (Cable)'],
  ['Elevación Lateral Sentado (Mancuerna)', 'Seated Lateral Raise (Dumbbell)'],
  ['Curls de Piernas de Pie', 'Standing Leg Curls'],
  ['Remo en T con Apoyo de Pecho', 'Chest Supported T Bar Row'],
];
const catalogCsv = [
  csv.split('\n')[0],
  ...Object.keys(catalog.templates).map((title, index) =>
    `Catálogo,"28 dic 2026, 18:00","${title.replaceAll('"', '""')}",${index},30,10`),
  ...newAliases.map(([es], index) => `Catálogo,"28 dic 2026, 18:00","${es}",${700 + index},30,10`),
  ...['Romanian Deadlift (Barbell)', 'Seated Cable Row - Bar Wide Grip']
    .map((name, index) => `Catálogo,"28 dic 2026, 18:00","${name}",${800 + index},30,10`),
  'Catálogo,"28 dic 2026, 18:00",front  squat (barbell),500,30,10',
  'Catálogo,"28 dic 2026, 18:00",Ejercicio sintético desconocido,501,30,10',
].join('\n') + '\n';
const catalogClient = JSON.parse(JSON.stringify(parseCsv(catalogCsv)));
const catalogSets = catalogClient.sessions[0].sets;
assert.ok(Object.keys(catalog.templates).length >= 450);
for (const set of catalogSets) {
  const [primary, ...secondary] = catalog.templates[set.exercise_title] || [];
  if (!primary) continue;
  assert.equal(set.muscle_group, catalog.groups[primary][0], set.exercise_title);
  assert.deepEqual(set.secondary_muscles, secondary.map(group => [catalog.groups[group][0], 0.5]));
}
for (const [es, en] of newAliases) {
  assert.equal(catalogSets.filter(set => set.exercise_title === en).length, 2, es);
  assert.ok(!catalogSets.some(set => set.exercise_title === es), es);
}
assert.ok(catalogSets.some(set => set.exercise_title === 'Romanian Deadlift (Barbell)'));
assert.ok(catalogSets.some(set => set.exercise_title === 'Seated Cable Row - Bar Wide Grip'));
assert.equal(catalogClient.exercise_muscle_map['front  squat (barbell)'], 'Cuádriceps');
assert.equal(catalogClient.exercise_muscle_map['Ejercicio sintético desconocido'], 'Otro');
assert.equal(catalogClient.exercise_muscle_map['Bench Press - Close Grip (Barbell)'], 'Tríceps');
assert.equal(catalogClient.exercise_muscle_map['Running'], 'Cardio');
assert.equal(catalogClient.exercise_muscle_map['Standing Calf Raise (Dumbbell)'], 'Gemelos');

const invalidDates = 'Inválido,"31 feb 2027, 18:00",Bench Press (Barbell),0,40,8\n'
  + 'Sin fecha,,Bench Press (Barbell),0,40,8\n';
const partial = parseCsv(csv + invalidDates);
assert.equal(partial.sessions.length, 3);
assert.equal(partial.skipped_rows, 2);
assert.throws(() => parseCsv(csv + '"comillas sin cerrar'), /comillas sin cerrar/);
assert.throws(() => parseCsv('columna\nvalor'), /faltan las columnas/);

const temporary = mkdtempSync(join(tmpdir(), 'hevy-parity-'));
let server;
let catalogServer;
try {
  const fixture = join(temporary, 'synthetic.csv');
  writeFileSync(fixture, csv);
  server = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sys, server
success, message = server.load_and_parse_csv(sys.argv[1])
assert success, message
print(json.dumps(server.CACHE))
`, fixture], { cwd: root, encoding: 'utf8' }));
  writeFileSync(fixture, catalogCsv);
  catalogServer = JSON.parse(execFileSync('python3', ['-B', '-c', `
import json, sys, server
data = server.parse_workout_csv(sys.argv[1], validate_export=True)
print(json.dumps({
    "sets": data["sessions"][0]["sets"],
    "exercise_muscle_map": data["exercise_muscle_map"],
    "exercise_secondary_map": data["exercise_secondary_map"],
}))
`, fixture], { cwd: root, encoding: 'utf8' }));
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
const classifySets = sets => sets.map(({ exercise_title, muscle_group, secondary_muscles }) => ({
  exercise_title, muscle_group, secondary_muscles,
}));
assert.deepEqual(classifySets(catalogServer.sets), classifySets(catalogSets));
assert.deepEqual(catalogServer.exercise_muscle_map, catalogClient.exercise_muscle_map);
assert.deepEqual(catalogServer.exercise_secondary_map, catalogClient.exercise_secondary_map);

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
  const totals = (frequency) => chartPoints(script, data.sessions, frequency, 'reps').map(point => point[1]);
  assert.deepEqual(totals('session'), [13, 10, 6]);
  assert.deepEqual(totals('week'), [23, 6]);
  assert.deepEqual(totals('month'), [13, 16]);
  assert.deepEqual(totals('year'), [13, 16]);
  const context = dashboardContext(script, data.sessions);
  const evaluate = source => vm.runInContext(source, context);
  evaluate(`currentFilterType = 'exercise'; currentFilterValue = 'Bench Press (Barbell)';`);
  assert.equal(evaluate("getSessionMetricValueForMetric(sessions[0], 'reps', false)"), 8);
  assert.equal(evaluate("getSessionMetricValueForMetric(sessions[0], 'reps', true)"), 8);
  evaluate(`currentFilterType = 'routine'; currentFilterValue = 'Full Body';`);
  assert.equal(evaluate("getSessionMetricValueForMetric(sessions[0], 'reps', false)"), 13);
  evaluate(`
    currentFilterType = 'muscle'; currentFilterValue = 'Tríceps';
    var sample = { sets: [
      { reps: 12, muscle_group: 'Pecho', secondary_muscles: [['Tríceps', 0.5]] },
      { reps: 9, muscle_group: 'Tríceps' },
      { reps: 1, muscle_group: 'Pecho', secondary_muscles: [['Tríceps', 0.5]] },
      { reps: 0, muscle_group: 'Pecho', secondary_muscles: [['Tríceps', 0.5]] },
    ] };
    useFractionalSets = false;
  `);
  assert.equal(evaluate("getSessionMetricValueForMetric(sample, 'reps', false)"), 9);
  evaluate("useFractionalSets = true");
  assert.equal(evaluate("getSessionMetricValueForMetric(sample, 'reps', true)"), 15.5);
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
  const dateStart = { value: '' };
  const dateEnd = { value: '' };
  const calendar = {
    activityCalendarGrid: { querySelectorAll: () => [] },
    calendarLegend: {},
    calendarRangeLabel: {},
    calendarRangeSelect: { value: '1m' },
  };
  const sessions = ['2026-10-20', '2026-10-21', '2026-10-27', '2026-10-28', '2026-11-03', '2026-11-04']
    .map(date_day => ({ date_day }));
  const context = dashboardContext(script, sessions, {
    document: {
      addEventListener() {},
      getElementById: id => ({ dateStart, dateEnd, ...calendar })[id],
      querySelectorAll: () => [],
    },
  });
  const execute = source => vm.runInContext(source, context);
  execute("updateUI = () => {}; allSessions = [{ date_day: '2024-03-31' }]; applyPresetRange('1m');");
  assert.deepEqual([dateStart.value, dateEnd.value], ['2024-02-29', '2024-03-31']);
  execute("allSessions = [{ date_day: '2024-02-29' }]; applyPresetRange('1y');");
  assert.deepEqual([dateStart.value, dateEnd.value], ['2023-02-28', '2024-02-29']);

  dateStart.value = '2026-10-28';
  dateEnd.value = '2026-11-03';
  execute('allSessions = sessions; filterSessions();');
  assert.equal(execute("filteredSessions.map(s => s.date_day).join(',')"), '2026-10-28,2026-11-03');
  assert.equal(execute("previousPeriodSessions.map(s => s.date_day).join(',')"), '2026-10-21,2026-10-27');
  execute('stepWeek(-1);');
  assert.deepEqual([dateStart.value, dateEnd.value], ['2026-10-21', '2026-10-27']);
  execute('stepWeek(1);');
  assert.deepEqual([dateStart.value, dateEnd.value], ['2026-10-28', '2026-11-03']);

  dateEnd.value = '2026-10-20';
  execute('filterSessions();');
  assert.equal(execute('filteredSessions.length + previousPeriodSessions.length'), 0);

  execute(`
    allSessions = ['2024-02-28', '2024-02-29', '2024-03-31']
      .map(date_day => ({ date_day, title: 'Prueba', total_volume: 10, total_sets: 1 }));
    renderActivityCalendar();
  `);
  assert.match(calendar.calendarRangeLabel.textContent, /^29 FEB.*31 MAR.*2 ses/);
  assert.doesNotMatch(calendar.activityCalendarGrid.innerHTML, /data-cal-date="2024-02-28"/);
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

console.log('CSV validation, per-session calculations, period averages, date ranges, charts and notifications passed.');
