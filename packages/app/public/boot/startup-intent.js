// Moves ?intent=<action> (PWA shortcuts) into localStorage and strips it from
// the URL before the app and its router start. Loaded as a classic blocking
// script from index.html, so it runs before the module entry; kept out of
// index.html so the CSP needs no 'unsafe-inline'.
(function () {
  try {
    var search = window.location.search || '';
    if (!search) return;
    var params = new URLSearchParams(search);
    var intent = params.get('intent');
    if (!intent) return;
    window.localStorage.setItem('budgero_startup_intent', intent);
    params.delete('intent');
    var nextSearch = params.toString();
    var nextUrl =
      window.location.pathname + (nextSearch ? '?' + nextSearch : '') + window.location.hash;
    if (nextUrl !== window.location.pathname + window.location.search + window.location.hash) {
      window.history.replaceState(null, document.title, nextUrl);
    }
  } catch (e) {
    // ignore
  }
})();
