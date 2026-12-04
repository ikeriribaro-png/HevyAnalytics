/* A short pass over dataset pixels only; the base chart stays unchanged for PNG export. */
(function (root) {
  'use strict';

  function install(Chart, host = root) {
    if (!Chart || typeof host.IntersectionObserver !== 'function' ||
        typeof host.matchMedia !== 'function' || typeof host.requestAnimationFrame !== 'function') return;

    const states = new WeakMap();
    const motion = host.matchMedia('(prefers-reduced-motion: reduce)');
    const limit = 1050;
    const interval = 7000;
    const document = host.document;

    function clearLayer(state) {
      if (state.frame !== null) host.cancelAnimationFrame(state.frame);
      state.frame = null;
      state.layer?.remove();
      state.layer = null;
    }

    function pause(state) {
      if (state.timer !== null) host.clearTimeout(state.timer);
      state.timer = null;
      clearLayer(state);
    }

    function canPlay(state) {
      return state.visible && !motion.matches && !document.hidden;
    }

    function schedule(chart, state) {
      if (!canPlay(state) || state.timer !== null) return;
      state.timer = host.setTimeout(() => {
        state.timer = null;
        if (canPlay(state)) start(chart, state);
      }, interval);
    }

    function start(chart, state) {
      if (!chart.getActiveElements?.().length) play(chart, state);
      schedule(chart, state);
    }

    function play(chart, state) {
      const area = chart.chartArea;
      const parent = chart.canvas?.parentElement;
      if (!area || area.width <= 0 || !parent || chart.width <= 0 || chart.height <= 0) {
        clearLayer(state);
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
        clearLayer(state);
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
        clearLayer(state);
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
        if (progress >= 1 || !canPlay(state) ||
            chart.width * scale !== state.startWidth || chart.height * scale !== state.startHeight) {
          clearLayer(state);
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
        if (states.has(chart) || !chart.canvas || !chart.chartArea) return;
        if (!chart.data.datasets.some(d => d.data.some(Number.isFinite))) return;

        const state = { observer: null, layer: null, frame: null, timer: null, visible: false };
        function refresh() {
          if (!canPlay(state)) pause(state);
          else if (state.timer === null && state.frame === null) start(chart, state);
        }
        state.refresh = refresh;
        states.set(chart, state);
        motion.addEventListener?.('change', refresh);
        document.addEventListener('visibilitychange', refresh);
        state.observer = new host.IntersectionObserver(entries => {
          const entry = entries[entries.length - 1];
          state.visible = Boolean(entry?.isIntersecting && entry.intersectionRatio >= .12);
          refresh();
        }, { threshold: .12 });
        state.observer.observe(chart.canvas);
      },
      afterEvent(chart, args) {
        const state = states.get(chart);
        if (!state || args.replay || !args.inChartArea || !canPlay(state)) return;
        // Don't compete with tooltips or a pointer tracking the chart.
        pause(state);
        schedule(chart, state);
      },
      afterDestroy(chart) {
        const state = states.get(chart);
        if (state) {
          pause(state);
          state.observer.disconnect();
          motion.removeEventListener?.('change', state.refresh);
          document.removeEventListener('visibilitychange', state.refresh);
        }
        states.delete(chart);
      },
    });
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = { install };
  else install(root.Chart);
})(globalThis);
