(function () {
  'use strict';

  var OVERLAY_ID = 'filterplus-audio-only';
  var timer;
  var config = { audioOnly: true, hideThumbnails: true, allowedChannels: [] };

  /*
   * הסרטון שהרקע אישר כשייך לערוץ מותר. ההחלטה עצמה ברקע, לפי
   * כתובת הלשונית; כאן רק מורידים את הכיסוי כשהתשובה חיובית.
   */
  var allowedVideo = null;
  var statusSeq = 0;

  function videoId() {
    return new URLSearchParams(location.search).get('v');
  }

  function isWatch() {
    return location.pathname === '/watch' && videoId();
  }

  function currentAllowed() {
    return !!(isWatch() && allowedVideo && allowedVideo === videoId());
  }

  function applyOverlay() {
    if (!config.audioOnly || !isWatch() || currentAllowed()) { removeOverlay(); return; }

    var player = document.querySelector('#movie_player');
    if (!player) return;

    var id = videoId();
    var existing = document.getElementById(OVERLAY_ID);
    if (existing && existing.dataset.v === id) return;

    removeOverlay();

    var overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    overlay.dataset.v = id;

    var logo = document.createElement('div');
    logo.className = 'filterplus-logo';

    // הסמל של Filter+: אותם מסלולים כמו בלוגו (assets/filterplus-logo.svg).
    var NS = 'http://www.w3.org/2000/svg';
    var shield = document.createElementNS(NS, 'svg');
    shield.setAttribute('viewBox', '290 205 446 460');
    shield.setAttribute('width', '93');
    shield.setAttribute('height', '96');

    var LOGO_PATHS = [
      'M 341 267 Q 426 263 512 219 Q 566 248 619 260 L 617 284 Q 564 273 512 246 Q 428 289 364 291 L 364 296 L 341 296 Z',
      'M 304 314 L 566 314 L 566 338 L 359 338 L 394 374 L 617 374 Q 618 394 631 407 L 554 487 L 554 560 L 469 596 L 469 487 Z ' +
        'M 415 397 L 492 478 L 492 561 L 531 545 L 531 478 L 607 397 Z',
      'M 341 377 L 364 402 L 364 428 Q 368 545 510 624 Q 652 545 659 414 L 683 398 Q 683 558 510 650 Q 341 558 341 428 Z'
    ];

    for (var p = 0; p < LOGO_PATHS.length; p++) {
      var path = document.createElementNS(NS, 'path');
      path.setAttribute('d', LOGO_PATHS[p]);
      path.setAttribute('fill', '#72D3DA');
      path.setAttribute('fill-rule', 'evenodd');
      shield.appendChild(path);
    }

    // סימן הפלוס
    var PLUS = [[638.5, 257, 29, 139], [583.5, 312, 139, 29]];

    for (var q = 0; q < PLUS.length; q++) {
      var bar = document.createElementNS(NS, 'rect');
      bar.setAttribute('x', PLUS[q][0]);
      bar.setAttribute('y', PLUS[q][1]);
      bar.setAttribute('width', PLUS[q][2]);
      bar.setAttribute('height', PLUS[q][3]);
      bar.setAttribute('rx', 14.5);
      bar.setAttribute('fill', '#DDF7FB');
      shield.appendChild(bar);
    }
    logo.appendChild(shield);

    var title = document.createElement('div');
    title.className = 'filterplus-logo-title';
    title.textContent = 'Filter+';
    logo.appendChild(title);

    overlay.appendChild(logo);

    var label = document.createElement('div');
    label.className = 'filterplus-audio-label';
    label.dir = 'rtl';
    label.textContent = '♫  מצב שמע בלבד';
    overlay.appendChild(label);

    player.appendChild(overlay);
  }

  function removeOverlay() {
    var el = document.getElementById(OVERLAY_ID);
    if (el) el.remove();
  }

  function hideThumbnails() {
    if (!config.hideThumbnails) return;
    var sel = 'ytd-thumbnail, ytd-playlist-thumbnail, yt-thumbnail-view-model';
    var thumbs = document.querySelectorAll(sel);
    for (var i = 0; i < thumbs.length; i++) {
      var el = thumbs[i];
      if (el.dataset.filterplusHidden) continue;
      el.dataset.filterplusHidden = '1';
      el.style.cssText += 'background:#1a2a3a!important;overflow:hidden!important;border-radius:8px!important;position:relative!important;';
      var imgs = el.querySelectorAll('img');
      for (var j = 0; j < imgs.length; j++) {
        imgs[j].style.visibility = 'hidden';
      }
    }
    var loose = document.querySelectorAll('img[src*="ytimg.com/vi/"]');
    for (var k = 0; k < loose.length; k++) {
      var img = loose[k];
      if (img.dataset.filterplusHidden) continue;
      var container = img.closest('yt-thumbnail-view-model, ytd-thumbnail, ytd-playlist-thumbnail');
      if (container) continue;
      img.dataset.filterplusHidden = '1';
      img.style.visibility = 'hidden';
    }
  }

  var thumbObserver;
  function startThumbObserver() {
    if (thumbObserver || !config.hideThumbnails) return;
    thumbObserver = new MutationObserver(function () { hideThumbnails(); });
    thumbObserver.observe(document.body, { childList: true, subtree: true });
  }

  function applyClasses() {
    document.documentElement.classList.toggle('filterplus-audio-only', config.audioOnly && !currentAllowed());
    document.documentElement.classList.toggle('filterplus-hide-thumbnails', config.hideThumbnails);
  }

  function applyAll() {
    applyClasses();
    applyOverlay();
    hideThumbnails();
    startThumbObserver();
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(applyAll, 150);
  }

  /*
   * הנגן התחיל לטעון לפני שההיתר הגיע, ובקשות הווידאו נחסמו. אם
   * אחרי ההיתר עדיין אין תמונה, טוענים את הדף מחדש מאותה נקודה —
   * פעם אחת לכל סרטון, כדי שלא תיווצר לולאה.
   */
  function ensurePicture(id) {
    setTimeout(function () {
      if (!currentAllowed() || videoId() !== id) return;
      var video = document.querySelector('#movie_player video');
      if (!video || video.videoWidth > 0) return;

      var flag = 'filterplus-reloaded-' + id;
      if (sessionStorage.getItem(flag)) return;
      sessionStorage.setItem(flag, '1');

      var url = new URL(location.href);
      var t = Math.floor(video.currentTime || 0);
      if (t > 0) url.searchParams.set('t', t + 's');
      location.replace(url.toString());
    }, 2500);
  }

  function checkStatus() {
    allowedVideo = null;
    if (!config.audioOnly || !config.allowedChannels || config.allowedChannels.length === 0 || !isWatch()) return;

    var seq = ++statusSeq;
    var id = videoId();
    chrome.runtime.sendMessage({ type: 'filterplus-video-status' }, function (resp) {
      if (chrome.runtime.lastError || !resp || seq !== statusSeq) return;
      if (resp.allowed && resp.videoId === id && videoId() === id) {
        allowedVideo = id;
        schedule();
        ensurePicture(id);
      }
    });
  }

  function onNavigateFinish() {
    checkStatus();
    schedule();
  }

  chrome.runtime.sendMessage({ type: 'filterplus-get-config' }, function (resp) {
    if (chrome.runtime.lastError || !resp) return;
    config = resp;
    checkStatus();
    schedule();
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg.type === 'filterplus-config') {
      config = msg.config;
      checkStatus();
      schedule();
    }
  });

  // יציאה מסרטון מותר: הכיסוי חוזר מיד וההיתר ברקע יורד.
  document.addEventListener('yt-navigate-start', function () {
    statusSeq++;
    if (allowedVideo) {
      allowedVideo = null;
      applyClasses();
    }
    chrome.runtime.sendMessage({ type: 'filterplus-leave' }, function () { void chrome.runtime.lastError; });
  });

  document.addEventListener('yt-navigate-finish', onNavigateFinish);
  document.addEventListener('yt-page-data-updated', schedule);

  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', schedule);
  else
    schedule();
})();
