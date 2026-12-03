const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = fs.readFileSync(require.resolve('../theme.js'), 'utf8');
test('mobile and desktop buttons name the destination theme and switch together', () => {
  const events = {};
  const root = { dataset: {}, classList: { toggle() {} } };
  const makeButton = () => ({
    icon: {}, label: {},
    querySelector(selector) { return selector === 'i' ? this.icon : this.label; },
    addEventListener(_name, fn) { this.click = fn; },
  });
  const buttons = [makeButton(), makeButton()];
  const saved = new Map();
  runInNewContext(source, {
    document: {
      documentElement: root, querySelectorAll: () => buttons,
      addEventListener(name, fn) { events[name] = fn; }, dispatchEvent() {},
    },
    window: { matchMedia: () => ({ matches: true, addEventListener() {} }) },
    localStorage: { getItem: key => saved.get(key), setItem: (key, val) => saved.set(key, val) },
    Event: function () {},
  });
  events.DOMContentLoaded();
  assert.equal(root.dataset.theme, 'dark');
  assert.deepEqual(buttons.map(b => b.label.textContent), ['Modo claro', 'Modo claro']);
  buttons[0].click();
  assert.equal(root.dataset.theme, 'light');
  assert.deepEqual(buttons.map(b => [b.label.textContent, b.icon.className, b.title]),
    Array(2).fill(['Modo oscuro', 'fa-solid fa-moon', 'Cambiar a modo oscuro']));
  buttons[1].click();
  assert.equal(root.dataset.theme, 'dark');
  assert.equal(saved.get('hevy.colorTheme'), 'dark');
});
