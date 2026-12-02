(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var KIOSK = params.has('kiosk');
  var REFRESH_MS = 30000;

  // Tile colours: tints of the Capgemini blues and teal.
  var PALETTE = [
    ['#d6e6f5', '#0b2f5c'],
    ['#d3eff8', '#0a3a52'],
    ['#dfe3f7', '#1d2460'],
    ['#d2f1ee', '#0b3d3b'],
    ['#e4edf7', '#12335a'],
    ['#cfe0f3', '#0a2a57'],
  ];

  var $ = function (id) { return document.getElementById(id); };
  var grid = $('grid');
  var dialog = $('dialog');
  var form = $('form');
  var viewer = $('viewer');
  var frame = $('frame');

  var apps = [];
  var submitCodeRequired = false;
  var editing = null;       // the app being edited, or null when submitting a new one
  var logoRemoved = false;  // "Remove logo" was pressed in the form
  var adminPin = sessionStorage.getItem('kioskAdminPin') || '';

  // A random key kept in this browser. It is what marks an app as "yours".
  var owner = localStorage.getItem('kioskOwner');
  if (!owner) {
    var bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    owner = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
    localStorage.setItem('kioskOwner', owner);
  }

  if (KIOSK) {
    document.body.classList.add('kiosk');
    $('kioskHint').textContent = 'Add your own app at ' + location.host;
  }

  function request(method, path, body, extraHeaders) {
    var headers = { 'x-owner': owner };
    if (body) headers['content-type'] = 'application/json';
    for (var k in extraHeaders || {}) headers[k] = extraHeaders[k];
    return fetch(path, { method: method, headers: headers, body: body ? JSON.stringify(body) : undefined })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
          return data;
        });
      });
  }

  var toastTimer;
  function toast(text, ms) {
    var el = $('toast');
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, ms || 4000);
  }

  function initials(name) {
    var words = name.trim().split(/\s+/);
    var caps = name.replace(/[^A-Z0-9]/g, '');
    if (words.length === 1 && caps.length >= 2) return caps.slice(0, 2);
    return name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
  }

  function colorFor(id) {
    var n = 0;
    for (var i = 0; i < id.length; i++) n = (n * 31 + id.charCodeAt(i)) >>> 0;
    return PALETTE[n % PALETTE.length];
  }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function logoSrc(app) {
    return app.logoUrl || '/api/logo/' + app.id + '?v=' + (app.logoV || 0);
  }

  function render() {
    var q = $('search').value.trim().toLowerCase();
    var shown = apps.filter(function (a) {
      return !q || (a.name + ' ' + a.description).toLowerCase().indexOf(q) !== -1;
    });

    grid.textContent = '';
    shown.forEach(function (app) {
      var colors = colorFor(app.id);
      var tile = el('a', 'tile');
      tile.href = app.url;
      tile.style.setProperty('--tile-bg', colors[0]);
      tile.style.setProperty('--tile-ink', colors[1]);
      if (KIOSK) {
        if (app.mode === 'embed') {
          tile.addEventListener('click', function (e) {
            e.preventDefault();
            openViewer(app);
          });
        }
      } else {
        tile.target = '_blank';
        tile.rel = 'noopener';
      }
      if (app.logo) {
        var badge = el('span', 'badge has-logo');
        var img = el('img');
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.src = logoSrc(app);
        img.addEventListener('error', function () {
          badge.className = 'badge';
          badge.textContent = initials(app.name);
        });
        badge.appendChild(img);
        tile.appendChild(badge);
      } else {
        tile.appendChild(el('span', 'badge', initials(app.name)));
      }
      tile.appendChild(el('span', 'tile-name', app.name));
      if (app.description) tile.appendChild(el('span', 'tile-desc', app.description));

      if (!KIOSK && (app.mine || adminPin)) {
        var ed = el('button', 'tile-btn edit', '✎');
        ed.type = 'button';
        ed.title = 'Edit ' + app.name;
        ed.setAttribute('aria-label', 'Edit ' + app.name);
        ed.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          openForm(app);
        });
        tile.appendChild(ed);

        var rm = el('button', 'tile-btn remove', '×');
        rm.type = 'button';
        rm.title = 'Remove ' + app.name;
        rm.setAttribute('aria-label', 'Remove ' + app.name);
        rm.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          removeApp(app);
        });
        tile.appendChild(rm);
      }
      grid.appendChild(tile);
    });

    $('count').textContent = apps.length + (apps.length === 1 ? ' app' : ' apps');
    var empty = $('empty');
    if (!apps.length) {
      empty.textContent = KIOSK
        ? 'No apps yet. Open ' + location.host + ' on your own device to add one.'
        : 'No apps yet. Submit the first one.';
    } else if (!shown.length) {
      empty.textContent = 'No apps match "' + $('search').value.trim() + '".';
    }
    empty.hidden = shown.length > 0;
  }

  function load(quiet) {
    return request('GET', '/api/apps')
      .then(function (data) {
        var changed = JSON.stringify(data.apps) !== JSON.stringify(apps);
        apps = data.apps;
        submitCodeRequired = !!data.submitCodeRequired;
        $('manageBtn').hidden = !data.adminEnabled;
        if (changed || !quiet) render();
      })
      .catch(function (err) {
        if (!quiet) toast('Could not load the apps. ' + err.message);
      });
  }

  function removeApp(app) {
    if (!confirm('Remove "' + app.name + '" from the library?')) return;
    var headers = !app.mine && adminPin ? { 'x-admin-pin': adminPin } : {};
    request('DELETE', '/api/apps/' + app.id, null, headers)
      .then(function () {
        toast('Removed ' + app.name + '.');
        return load();
      })
      .catch(function (err) {
        if (/PIN/.test(err.message)) setAdmin('');
        toast(err.message);
        load();
      });
  }

  function setAdmin(pin) {
    adminPin = pin;
    if (pin) sessionStorage.setItem('kioskAdminPin', pin);
    else sessionStorage.removeItem('kioskAdminPin');
    $('manageBtn').textContent = pin ? 'Stop managing' : 'Manage all apps';
    render();
  }

  // ----- logo -----

  var logoData = '';

  function clearLogo() {
    logoData = '';
    $('logoPreview').hidden = true;
    $('logoPreview').removeAttribute('src');
    $('removeLogoBtn').hidden = true;
  }

  // Shrinks the chosen image to fit 256 x 256 and keeps it as a PNG data URL.
  function readLogo(file) {
    return new Promise(function (resolve, reject) {
      if (file.type !== 'image/png' && file.type !== 'image/jpeg') {
        return reject(new Error('The logo must be a PNG or JPEG image.'));
      }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, 256 / Math.max(img.width, img.height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/png'));
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('That file could not be read as an image.'));
      };
      img.src = url;
    });
  }

  form.elements.logo.addEventListener('change', function () {
    var file = form.elements.logo.files[0];
    var err = $('formError');
    err.hidden = true;
    clearLogo();
    if (!file) return showLinkPreview();
    readLogo(file)
      .then(function (data) {
        logoData = data;
        logoRemoved = false;
        form.elements.logoUrl.value = '';
        $('logoPreview').src = data;
        $('logoPreview').hidden = false;
      })
      .catch(function (e) {
        form.elements.logo.value = '';
        err.textContent = e.message;
        err.hidden = false;
      });
  });

  // A logo link is shown as typed; the browser loads it straight from that address.
  var linkOk = true;
  function showLinkPreview() {
    var link = form.elements.logoUrl.value.trim();
    var preview = $('logoPreview');
    linkOk = true;
    if (logoData) return;
    if (!/^https?:\/\//i.test(link)) {
      // While editing, an app's stored logo stays in the preview until it is replaced or removed.
      if (editing && editing.logo && !editing.logoUrl && !logoRemoved) {
        preview.src = logoSrc(editing);
        preview.hidden = false;
        $('removeLogoBtn').hidden = false;
        return;
      }
      preview.hidden = true;
      preview.removeAttribute('src');
      return;
    }
    linkOk = false;
    preview.src = link;
    preview.hidden = false;
  }
  $('logoPreview').addEventListener('load', function () { linkOk = true; });
  $('logoPreview').addEventListener('error', function () { this.hidden = true; });
  form.elements.logoUrl.addEventListener('input', function () {
    if (form.elements.logoUrl.value.trim() && logoData) {
      form.elements.logo.value = '';
      logoData = '';
    }
    showLinkPreview();
  });

  // ----- kiosk viewer -----

  function openViewer(app) {
    frame.src = app.url;
    viewer.hidden = false;
    history.pushState({ viewer: true }, '');
  }

  function closeViewer() {
    viewer.hidden = true;
    frame.src = 'about:blank';
    load(true);
  }

  $('homeBtn').addEventListener('click', function () { history.back(); });
  window.addEventListener('popstate', function () {
    if (!viewer.hidden) closeViewer();
  });

  // ----- events -----

  $('search').addEventListener('input', render);

  // Opens the form empty to submit a new app, or filled in to edit one.
  function openForm(app) {
    editing = app || null;
    logoRemoved = false;
    form.reset();
    clearLogo();
    $('formError').hidden = true;
    $('formTitle').textContent = app ? 'Edit app' : 'Submit an app';
    $('saveBtn').textContent = app ? 'Save changes' : 'Add to library';
    $('codeField').hidden = !!app || !submitCodeRequired;
    if (app) {
      form.elements.name.value = app.name;
      form.elements.url.value = app.url;
      form.elements.description.value = app.description;
      form.elements.mode.value = app.mode;
      form.elements.logoUrl.value = app.logoUrl || '';
    }
    showLinkPreview();
    dialog.showModal();
  }

  $('submitBtn').addEventListener('click', function () { openForm(null); });

  $('removeLogoBtn').addEventListener('click', function () {
    logoRemoved = true;
    form.elements.logo.value = '';
    form.elements.logoUrl.value = '';
    clearLogo();
  });
  $('cancelBtn').addEventListener('click', function () { dialog.close(); });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var data = {
      name: form.elements.name.value,
      url: form.elements.url.value,
      description: form.elements.description.value,
      mode: form.elements.mode.value,
      code: form.elements.code.value,
      logo: logoData,
      logoUrl: logoData ? '' : form.elements.logoUrl.value.trim(),
    };
    var target = editing;
    if (target && !data.logo && !data.logoUrl && (logoRemoved || target.logoUrl)) data.removeLogo = true;
    var err = $('formError');
    err.hidden = true;
    if (data.logoUrl && !linkOk) {
      err.textContent = 'That logo link did not load as an image. Check the link, or upload the file instead.';
      err.hidden = false;
      return;
    }
    $('saveBtn').disabled = true;
    $('saveBtn').textContent = target ? 'Saving…' : 'Adding…';
    var call = target
      ? request('PATCH', '/api/apps/' + target.id, data, !target.mine && adminPin ? { 'x-admin-pin': adminPin } : {})
      : request('POST', '/api/apps', data);
    call
      .then(function (out) {
        dialog.close();
        var done = target ? 'Saved' : 'Added';
        toast(out.note ? done + '. ' + out.note : done + ' ' + out.app.name + '.', out.note ? 8000 : 4000);
        return load();
      })
      .catch(function (e2) {
        err.textContent = e2.message;
        err.hidden = false;
      })
      .then(function () {
        $('saveBtn').disabled = false;
        $('saveBtn').textContent = target ? 'Save changes' : 'Add to library';
      });
  });

  $('manageBtn').addEventListener('click', function () {
    if (adminPin) return setAdmin('');
    var pin = prompt('Admin PIN');
    if (pin) setAdmin(pin);
  });

  if (adminPin) $('manageBtn').textContent = 'Stop managing';

  load();
  setInterval(function () {
    if (viewer.hidden && !dialog.open) load(true);
  }, REFRESH_MS);
})();
