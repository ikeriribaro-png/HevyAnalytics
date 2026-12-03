(() => {
  const root = document.documentElement;
  const storageKey = 'hevy.colorTheme';
  const system = window.matchMedia('(prefers-color-scheme: dark)');
  let preference;
  try { preference = localStorage.getItem(storageKey); } catch (_) {}
  if (preference !== 'light' && preference !== 'dark') preference = null;

  function applyTheme() {
    const theme = preference || (system.matches ? 'dark' : 'light');
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'dark');
    updateButtons();
    document.dispatchEvent(new Event('hevy-theme-change'));
  }

  function updateButtons() {
    const light = root.dataset.theme === 'light';
    document.querySelectorAll('[data-theme-toggle]').forEach(button => {
      const label = light ? 'Modo oscuro' : 'Modo claro';
      button.title = `Cambiar a ${label.toLowerCase()}`;
      button.querySelector('i').className = light ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
      button.querySelector('[data-theme-label]').textContent = label;
    });
  }

  function toggle() {
    preference = root.dataset.theme === 'light' ? 'dark' : 'light';
    try { localStorage.setItem(storageKey, preference); } catch (_) {}
    applyTheme();
  }

  window.HevyTheme = {
    chartColors() {
      const style = getComputedStyle(root);
      const color = name => style.getPropertyValue(`--hevy-${name}`).trim();
      return {
        light: root.dataset.theme === 'light',
        foreground: color('foreground'),
        chartText: color('chart-text'),
        chartGrid: color('chart-grid'),
        surface: color('surface'),
        border: color('border'),
        canvas: color('canvas'),
        previous: color('chart-previous'),
        previousFill: color('chart-previous-fill'),
      };
    },
  };

  applyTheme();
  system.addEventListener('change', applyTheme);
  document.addEventListener('DOMContentLoaded', () => {
    updateButtons();
    document.querySelectorAll('[data-theme-toggle]').forEach(button => button.addEventListener('click', toggle));
  });
})();
