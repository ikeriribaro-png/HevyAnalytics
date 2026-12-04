const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('../chart-gleam.js');

function fixture(reduced = false) {
  let plugin, observer, next = 0, renderCount = 0, painted = 0, removed = 0;
  const media = { matches: reduced, addEventListener(_type, fn) { this.listener = fn; }, removeEventListener() {} };
  const frames = new Map(), layers = [];
  const ctx = {
    scale(){}, save(){}, beginPath(){}, rect(){}, clip(){}, restore(){}, clearRect(){},
    drawImage(){}, createLinearGradient(){return { addColorStop(){} };},
    fillRect(){ renderCount++; },
  };
  const host = {
    document: {
      hidden: false, documentElement: { dataset: {theme: 'dark'} },
      createElement: () => ({ getContext: () => ctx, setAttribute(){}, remove(){ removed++; } }),
    },
    matchMedia: () => media,
    IntersectionObserver: class {
      constructor(fn) { this.fn = fn; observer = this; }
      observe(el) { this.element = el; }
      disconnect() { this.disconnected = true; }
    },
    requestAnimationFrame(fn) { frames.set(++next, fn); return next; },
    cancelAnimationFrame(key) { frames.delete(key); },
  };
  install({ register(p) { plugin = p; } }, host);
  const draw = drawCtx => { assert.equal(drawCtx, ctx); painted++; };
  const chart = {
    data: { datasets: [{data: [15, 20]}] },
    chartArea: { width: 90, height: 50, top: 0, left: 10, right: 100, bottom: 50 },
    width: 100, height: 60, currentDevicePixelRatio: 2,
    canvas: { parentElement: { appendChild(child) { layers.push(child); } } },
    getSortedVisibleDatasetMetas: () => [{index: 0, dataset: { draw }, data: [{draw}, {draw}]}],
    getDataVisibility: i => i === 0,
    ctx: { getImageData() { throw Error('Must never modify export canvas'); } },
  };
  function frame(at) {
    for (const [k, fn] of [...frames]) { frames.delete(k); fn(at); }
  }
  return { plugin, chart, host, get observer() { return observer; }, frame, frames, layers, media,
    get painted(){ return painted; }, get renderCount(){ return renderCount; }, get removed(){ return removed; } };
}

test('masks actual dataset elements once, runs only when visible and never paints into the chart canvas', () => {
  const f = fixture();
  f.plugin.afterRender(f.chart);
  assert.equal(f.observer.element, f.chart.canvas);
  f.observer.fn([{isIntersecting: false}]);
  assert.equal(f.frames.size, 0);
  f.observer.fn([{isIntersecting: true}]);
  assert.equal(f.painted, 2);
  assert.equal(f.layers.length, 1);
  assert.equal(f.layers[0].className, 'chart-gleam');
  assert.equal(f.layers[0].width, 200);
  f.frame(0);
  f.frame(550);
  assert.equal(f.renderCount, 2);
  f.frame(1200);
  assert.equal(f.frames.size, 0);
  assert.equal(f.removed, 1);
  f.plugin.afterRender(f.chart);
  assert.equal(f.layers.length, 1);
});

test('skips empty/reduced-motion renders and releases observers or frames when leaving, interacting or destroying', () => {
  const reduced = fixture(true);
  reduced.plugin.afterRender(reduced.chart);
  assert.equal(reduced.observer, undefined);
  const empty = fixture();
  empty.chart.data.datasets[0].data = [];
  empty.plugin.afterRender(empty.chart);
  assert.equal(empty.observer, undefined);
  for (const stop of ['event', 'leave', 'destroy', 'motion']) {
    const f = fixture();
    f.plugin.afterRender(f.chart);
    f.observer.fn([{isIntersecting: true}]);
    if (stop === 'event') f.plugin.afterEvent(f.chart, {inChartArea:true, replay:false});
    if (stop === 'leave') f.observer.fn([{isIntersecting: false}]);
    if (stop === 'destroy') f.plugin.afterDestroy(f.chart);
    if (stop === 'motion') {
      f.media.matches = true;
      f.media.listener();
    }
    assert.equal(f.frames.size, 0, stop);
    assert.equal(f.removed, 1, stop);
    assert.equal(f.observer.disconnected, true, stop);
  }
});
