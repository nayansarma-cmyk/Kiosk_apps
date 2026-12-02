// Kiosk mode: decides whether this screen is a kiosk, and if so locks the page down
// for an unattended touchscreen. Loaded before app.js, which reads window.KIOSK_MODE.
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var mq = function (q) { return window.matchMedia(q).matches; };

  var installed = mq('(display-mode: fullscreen)') || mq('(display-mode: standalone)');
  // A portrait screen at least 480px wide is signage, not a phone or a desktop monitor.
  var portraitScreen = screen.height > screen.width && screen.width >= 480;

  var kiosk = !params.has('demo') && (params.has('kiosk') || installed || portraitScreen);
  window.KIOSK_MODE = kiosk;

  // The service worker makes the site installable. It never caches (see sw.js).
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('/sw.js').catch(function () {});
  }

  if (!kiosk) return;

  document.body.classList.add('kiosk');

  // ----- no zoom, no context menu -----

  var viewport = document.getElementById('viewport');
  if (viewport) {
    viewport.setAttribute('content', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no');
  }
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  document.addEventListener('touchmove', function (e) {
    if (e.touches.length > 1) e.preventDefault(); // pinch
  }, { passive: false });
  document.addEventListener('gesturestart', function (e) { e.preventDefault(); });
  document.addEventListener('wheel', function (e) {
    if (e.ctrlKey) e.preventDefault(); // trackpad pinch and ctrl + wheel
  }, { passive: false });

  // ----- hide the mouse cursor after 3 seconds without movement -----

  var idleTimer;
  function wake() {
    document.body.classList.remove('idle');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { document.body.classList.add('idle'); }, 3000);
  }
  document.addEventListener('mousemove', wake);
  document.addEventListener('mousedown', wake);
  wake();

  // ----- keep the screen awake -----

  var wakeLock = null;
  function keepAwake() {
    if (!('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(function (lock) {
      wakeLock = lock;
      lock.addEventListener('release', function () { wakeLock = null; });
    }).catch(function () {});
  }
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && !wakeLock) keepAwake();
  });
  keepAwake();

  // ----- full screen -----

  var start = document.getElementById('start');
  var root = document.documentElement;
  var canFullscreen = !!(root.requestFullscreen || root.webkitRequestFullscreen);
  var gaveUp = false; // the browser refused full screen, so stop asking

  function isFull() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement) ||
      mq('(display-mode: fullscreen)') ||
      // Kiosk browsers already cover the whole screen without the Fullscreen API.
      (window.innerWidth >= screen.width && window.innerHeight >= screen.height);
  }

  function updatePrompt() {
    if (start) start.hidden = isFull() || !canFullscreen || gaveUp;
  }

  function goFull() {
    var done = function () { keepAwake(); updatePrompt(); };
    var failed = function () { gaveUp = true; updatePrompt(); };
    try {
      var result = root.requestFullscreen
        ? root.requestFullscreen({ navigationUI: 'hide' })
        : root.webkitRequestFullscreen();
      if (result && result.then) result.then(done, failed);
      else done();
    } catch (e) {
      failed();
    }
  }

  if (start) {
    // A tap, or any key such as OK on a remote, starts full screen.
    start.addEventListener('click', goFull);
    document.addEventListener('keydown', function (e) {
      if (start.hidden) return;
      e.preventDefault();
      goFull();
    });
  }
  document.addEventListener('fullscreenchange', updatePrompt);
  document.addEventListener('webkitfullscreenchange', updatePrompt);
  window.addEventListener('resize', updatePrompt);
  updatePrompt();
})();
