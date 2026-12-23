// Runs before the first paint so the chosen look never flashes.
(function () {
  'use strict';
  const KEY = 'asado-tema';
  const COLORS = { brasas: '#292625', mantel: '#c0202e', malbec: '#290914' };   // browser bar
  function apply(name) {
    const theme = Object.hasOwn(COLORS, name) ? name : 'brasas';
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = COLORS[theme];
    return theme;
  }
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch (e) { /* storage blocked: default look */ }
  window.AsadoTheme = {
    current: apply(saved),
    set(name) {
      this.current = apply(name);
      try { localStorage.setItem(KEY, this.current); } catch (e) { /* lasts until reload */ }
    },
  };
})();
