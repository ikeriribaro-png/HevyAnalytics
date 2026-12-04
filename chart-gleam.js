/* A short pass over dataset pixels only; the base chart stays unchanged for PNG export. */
(function (root) {
  'use strict';

  function install(Chart, host = root) {
    if (!Chart || typeof host.IntersectionObserver !== 'function' ||
        typeof host.matchMedia !== 'function' || typeof host.requestAnimationFrame !== 'function') return;

    const states = new WeakMap();
    const motion = host.matchMedia('(prefers-reduced-motion: reduce)');
    const limit = 1050;

    function clear(state) {
      state.observer?.disconnect();
      state.observer = null;
      if (state.frame !== null) host.cancelAnimationFrame(state.frame);
      state.frame = null;
      state.layer?.remove();
      state.layer = null;
      motion.removeEventListener?.('change', state.onMotionChange);
    }

    function play(chart, state) {
      const area = chart.chartArea;
      const parent = chart.canvas?.parentElement;
      if (!area || area.width <= 0 || !parent || chart.width <= 0 || chart.height <= 0) {
        clear(state);
        return;
      }

      const mask = host.document.createElement('canvas');
      const layer = host.document.createElement('canvas');
      const scale = Math.min(2, Math.max(1, chart.currentDevicePixelRatio || 1));
      const w = Math.ceil(chart.width * scale), h = Math.ceil(chart.height * scale);
      mask.width = layer.width = w;
      mask.height = layer.height = h;
      const maskCtx = mask.getContext('2d'), ctx = layer.getContext('2d');
      if (!maskCtx || !ctx) {
        clear(state);
        return;
      }

      // Chart.js already knows the exact paths, radii, hidden slices and curves.
      // Draw only those elements here (not grid, labels, fills or tooltip).
      maskCtx.scale(scale, scale);
      maskCtx.save();
      maskCtx.beginPath();
      maskCtx.rect(area.left - 4, area.top - 4, area.width + 8, area.height + 8);
      maskCtx.clip();
      let painted = false;
      for (const meta of chart.getSortedVisibleDatasetMetas()) {
        if (!chart.data.datasets[meta.index].data.some(Number.isFinite)) continue;
        if (typeof meta.dataset?.draw === 'function') {
          meta.dataset.draw(maskCtx, area, 0, meta.data.length);
          painted = true;
        }
        for (const [i, element] of meta.data.entries()) {
          if (element.skip || element.hidden || !chart.getDataVisibility(i)) continue;
          element.draw(maskCtx, area);
          painted = true;
        }
      }
      maskCtx.restore();
      if (!painted) {
        clear(state);
        return;
      }

      layer.className = 'chart-gleam';
      layer.setAttribute('aria-hidden', 'true');
      parent.appendChild(layer);
      state.layer = layer;
      const bright = host.document.documentElement.dataset.theme === 'light';
      const center = bright ? 'rgba(255,255,255,.82)' : 'rgba(237,249,255,.96)';
      const edge = bright ? 'rgba(255,255,255,.48)' : 'rgba(132,207,255,.56)';
      const band = Math.max(20, Math.min(72, area.width * .15)) * scale;
      const left = area.left * scale, right = area.right * scale;
      let first = null;

      function draw(now) {
        if (first === null) first = now;
        const progress = (now - first) / limit;
        if (progress >= 1 || motion.matches || host.document.hidden ||
            chart.width * scale !== state.startWidth || chart.height * scale !== state.startHeight) {
          clear(state);
          return;
        }

        const x = left - band + progress * (right - left + 2 * band);
        ctx.globalCompositeOperation = 'source-over';
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(mask, 0, 0);
        const streak = ctx.createLinearGradient(x - band, 0, x + band, 0);
        streak.addColorStop(0, 'transparent');
        streak.addColorStop(.33, edge);
        streak.addColorStop(.5, center);
        streak.addColorStop(.67, edge);
        streak.addColorStop(1, 'transparent');
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = streak;
        ctx.fillRect(0, 0, w, h);
        state.frame = host.requestAnimationFrame(draw);
      }

      state.startWidth = chart.width * scale;
      state.startHeight = chart.height * scale;
      state.frame = host.requestAnimationFrame(draw);
    }

    Chart.register({
      id: 'hevyPlotGleam',
      afterRender(chart) {
        if (states.has(chart) || motion.matches || !chart.canvas || !chart.chartArea) return;
        if (!chart.data.datasets.some(d => d.data.some(Number.isFinite))) return;

        const state = { observer: null, layer: null, frame: null, used: false };
        state.onMotionChange = () => { if (motion.matches) clear(state); };
        states.set(chart, state);
        motion.addEventListener?.('change', state.onMotionChange);
        state.observer = new host.IntersectionObserver(entries => {
          if (entries.at(-1)?.isIntersecting && !state.used) {
            state.used = true;
            play(chart, state);
          } else if (state.used && !entries.at(-1)?.isIntersecting) {
            clear(state);
          }
        }, { threshold: .12 });
        state.observer.observe(chart.canvas);
      },
      afterEvent(chart, args) {
        const state = states.get(chart);
        if (state?.layer && args.inChartArea && !args.replay) clear(state);
      },
      afterDestroy(chart) {
        const state = states.get(chart);
        if (state) clear(state);
        states.delete(chart);
      },
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { install };
  else install(root.Chart);
})(globalThis);
