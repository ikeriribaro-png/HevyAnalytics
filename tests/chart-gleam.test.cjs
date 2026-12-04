const test = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('../chart-gleam.js');

function fixture(reduced = false) {
  let plugin, observer, next = 0, renderCount = 0, painted = 0, removed = 0;
  const media = { matches: reduced, addEventListener(_type, fn) { this.listener = fn; }, removeEventListener() {} };
  const frames = new Map(), timers = new Map(), layers = [];
  const ctx = {
    scale(){}, save(){}, beginPath(){}, rect(){}, clip(){}, restore(){}, clearRect(){},
    drawImage(){}, createLinearGradient(){return { addColorStop(){} };},
    fillRect(){ renderCount++; },
  };
  const host = {
    document: {
      hidden: false, addEventListener(_type, fn) { this.listener = fn; }, removeEventListener() {}, documentElement: { dataset: {theme: 'dark'} },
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
    setTimeout(fn, delay) { timers.set(++next, {fn, delay}); return next; },
    clearTimeout(key) { timers.delete(key); },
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
  function timer() {
    assert.equal(timers.size, 1);
    const [key, {fn, delay}] = timers.entries().next().value;
    assert.equal(delay, 7000);
    timers.delete(key);
    fn();
  }
  return { plugin, chart, host, timers, timer, get observer() { return observer; }, frame, frames, layers, media,
    get painted(){ return painted; }, get renderCount(){ return renderCount; }, get removed(){ return removed; } };
}

const inside = [{isIntersecting: true, intersectionRatio: .8}];
const outside = [{isIntersecting: true, intersectionRatio: .05}];

test('sweeps the actual dataset every seven seconds while visible, without touching the export canvas', () => {
  const f = fixture();
  f.plugin.afterRender(f.chart);
  assert.equal(f.observer.element, f.chart.canvas);
  f.observer.fn(outside);
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
  f.observer.fn(inside);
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
  f.timer();
  assert.equal(f.layers.length, 2);
  assert.equal(f.timers.size, 1);
});

test('pauses offscreen, in a hidden tab or in reduced motion, and resumes without doubled timers', () => {
  const f = fixture(true);
  f.plugin.afterRender(f.chart);
  f.observer.fn(inside);
  assert.equal(f.timers.size, 0);
  f.media.matches = false;
  f.media.listener();
  f.observer.fn(inside);
  assert.equal(f.timers.size, 1);
  f.observer.fn(outside);
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
  f.observer.fn(inside);
  f.host.document.hidden = true;
  f.host.document.listener();
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
  f.host.document.hidden = false;
  f.host.document.listener();
  assert.equal(f.timers.size, 1);
  f.media.matches = true;
  f.media.listener();
  assert.equal(f.timers.size, 0);
  f.plugin.afterDestroy(f.chart);
  assert.equal(f.observer.disconnected, true);
});

test('leaves empty charts alone and defers the sweep while the user is interacting', () => {
  const empty = fixture();
  empty.chart.data.datasets[0].data = [];
  empty.plugin.afterRender(empty.chart);
  assert.equal(empty.observer, undefined);

  const f = fixture();
  f.plugin.afterRender(f.chart);
  f.observer.fn(inside);
  f.plugin.afterEvent(f.chart, {inChartArea:true, replay:false});
  assert.equal(f.frames.size, 0);
  assert.equal(f.removed, 1);
  f.chart.getActiveElements = () => [{}];
  f.timer();
  assert.equal(f.layers.length, 1);
  f.chart.getActiveElements = () => [];
  f.timer();
  assert.equal(f.layers.length, 2);
  f.plugin.afterDestroy(f.chart);
  assert.equal(f.frames.size, 0);
  assert.equal(f.timers.size, 0);
});
