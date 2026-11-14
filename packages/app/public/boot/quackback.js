// Quackback feedback widget loader. Defines a queueing stub so app code can
// call window.Quackback(...) before the SDK has loaded, then loads the SDK.
// Kept out of index.html so the CSP needs no 'unsafe-inline'.
(function (w, d) {
  if (w.Quackback) return;
  w.Quackback = function () {
    (w.Quackback.q = w.Quackback.q || []).push(arguments);
  };
  var s = d.createElement('script');
  s.async = true;
  s.src = 'https://feedback.budgero.app/api/widget/sdk.js';
  d.head.appendChild(s);
})(window, document);

// We open the widget from our own in-app feedback button (HeaderBar /
// MobileTopBar), so suppress Quackback's floating launcher: it has no
// room on mobile and overlaps the app chrome.
window.Quackback('init', { launcher: false });
