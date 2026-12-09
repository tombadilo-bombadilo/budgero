// Applies the text size (Settings → Appearance) before the first paint; see
// src/shared/lib/text-size/text-size.ts. Loaded as a classic blocking script
// from index.html; kept out of the HTML so the CSP needs no 'unsafe-inline'.
(function () {
  try {
    var size = window.localStorage.getItem('budgero:text-size');
    if (size === 'large' || size === 'larger') {
      document.documentElement.setAttribute('data-text-size', size);
    }
  } catch (e) {
    // storage blocked: default size
  }
})();
