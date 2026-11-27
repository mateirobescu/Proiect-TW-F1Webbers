// Runs before the first paint so a dark page never flashes white. It is a file,
// not an inline script, because the Content-Security-Policy forbids those.
(function () {
  var saved = null;
  try {
    saved = localStorage.getItem('theme');
  } catch (e) {
    // Storage is blocked: follow the system.
  }
  var dark = saved ? saved === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.classList.toggle('dark', dark);
})();
