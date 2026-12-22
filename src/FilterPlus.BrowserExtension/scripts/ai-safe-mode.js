(function () {
  'use strict';

  /*
   * FilterPlus AI Safe Mode
   *
   * שתי שכבות סינון:
   * 1. תמונות — תמונה שגדולה מ-MIN_SIZE בשני הצירים מוסתרת.
   * 2. טקסט — כשיש רשימת מילים חסומות, פסקה שמכילה ביטוי
   *    מהרשימה מטושטשת. ההתאמה אינה תלוית רישיות.
   */

  var MIN_SIZE = 64;
  var PLACEHOLDER_CLASS = 'filterplus-ai-placeholder';
  var BLUR_CLASS = 'filterplus-ai-blurred';
  var BLUR_OVERLAY_CLASS = 'filterplus-ai-blur-overlay';
  var active = false;
  var blockedRe = null;  // RegExp | null

  /* ─── הפעלה / כיבוי ─── */

  function init(keywords) {
    document.documentElement.classList.add('filterplus-ai-safe');
    buildKeywordRegex(keywords);
    if (!active) {
      active = true;
      processAll();
      observe();
    } else {
      rescanText();
    }
  }

  function disable() {
    if (!active) return;
    active = false;
    blockedRe = null;
    document.documentElement.classList.remove('filterplus-ai-safe');
    var hidden = document.querySelectorAll('[data-filterplus-ai-hidden]');
    for (var i = 0; i < hidden.length; i++) {
      hidden[i].style.removeProperty('visibility');
      hidden[i].removeAttribute('data-filterplus-ai-hidden');
    }
    var placeholders = document.querySelectorAll('.' + PLACEHOLDER_CLASS);
    for (var j = 0; j < placeholders.length; j++) placeholders[j].remove();

    var blurred = document.querySelectorAll('.' + BLUR_CLASS);
    for (var k = 0; k < blurred.length; k++) blurred[k].classList.remove(BLUR_CLASS);
    var overlays = document.querySelectorAll('.' + BLUR_OVERLAY_CLASS);
    for (var m = 0; m < overlays.length; m++) overlays[m].remove();
  }

  /* ─── מילים חסומות ─── */

  function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /*
   * מילה שלמה, בכל שפה.
   *
   * קודם רק מילים באותיות לטיניות נבדקו כמילה שלמה, וכל השאר נבדקו
   * כרצף אותיות. בעברית זה תפס כמעט כל תשובה: "מין" בתוך "זמין",
   * "זין" בתוך "מזין", "ישו" בתוך "ברישום". עכשיו ביטוי נתפס רק
   * כשאין אות או ספרה צמודה אליו משני הצדדים.
   *
   * בעברית מילה מקבלת אותיות שימוש בתחילתה ("והפורנו", "בסקס"),
   * ולכן הן מותרות לפני ביטוי של ארבע אותיות ומעלה. בביטוי קצר
   * יותר הן יוצרות מילים אחרות ("הזין" הוא גם פועל), ושם נדרשת
   * המילה בדיוק כפי שנכתבה.
   */
  var EDGE_BEFORE = '(?<![\\p{L}\\p{N}_])';
  var EDGE_AFTER = '(?![\\p{L}\\p{N}_])';
  var HEBREW_PREFIX = '[\u05D5\u05D4\u05D1\u05DC\u05DB\u05E9\u05DE]{0,2}';
  var STARTS_HEBREW = /^[\u05D0-\u05EA]/;
  var PREFIX_MIN_LENGTH = 4;

  function buildKeywordRegex(keywords) {
    if (!keywords || keywords.length === 0) { blockedRe = null; return; }
    var parts = [];
    for (var i = 0; i < keywords.length; i++) {
      var kw = keywords[i].trim();
      if (!kw) continue;
      var escaped = escapeRegex(kw).replace(/\s+/g, '\\s+');
      if (STARTS_HEBREW.test(kw) && kw.length >= PREFIX_MIN_LENGTH) escaped = HEBREW_PREFIX + escaped;
      parts.push(escaped);
    }
    try {
      blockedRe = parts.length > 0
        ? new RegExp(EDGE_BEFORE + '(?:' + parts.join('|') + ')' + EDGE_AFTER, 'iu')
        : null;
    } catch (e) {
      blockedRe = null;
    }
  }

  /* ─── גודל תמונה ─── */

  function isContentSize(el) {
    var w = el.naturalWidth || el.width || 0;
    var h = el.naturalHeight || el.height || 0;
    if (w > MIN_SIZE && h > MIN_SIZE) return true;
    var rect = el.getBoundingClientRect();
    return rect.width > MIN_SIZE && rect.height > MIN_SIZE;
  }

  function isUiImage(img) {
    if (img.closest('nav, header, [role="banner"], [role="navigation"]')) return true;
    if (img.closest('[class*="avatar"], [class*="Avatar"]')) return true;
    var rect = img.getBoundingClientRect();
    if (rect.width <= MIN_SIZE || rect.height <= MIN_SIZE) return true;
    return false;
  }

  /* ─── הסתרת תמונה ─── */

  function hideElement(el) {
    if (el.dataset.filterplusAiHidden) return;
    el.dataset.filterplusAiHidden = '1';
    el.style.visibility = 'hidden';
    if (!el.parentNode) return;
    var existing = el.nextElementSibling;
    if (existing && existing.classList.contains(PLACEHOLDER_CLASS)) return;
    var ph = document.createElement('div');
    ph.className = PLACEHOLDER_CLASS;
    ph.dir = 'rtl';
    ph.textContent = '🛡️ Filter+\u200E: תמונה הוסתרה';
    el.parentNode.insertBefore(ph, el.nextSibling);
  }

  /* ─── טשטוש הפסקה ─── */

  /*
   * מה מטושטש: הפסקה שבה המילה מופיעה, ולא יותר.
   *
   * קודם התוסף חיפש "בלוק הודעה" לפי שמות מחלקות ותכונות של כל אתר.
   * זה נשבר לשני הכיוונים: באתר אחד הסלקטור תפס את מה שעוטף את כל
   * השיחה וטשטש אותה כולה, ובממשק החדש של ChatGPT (נמדד) לא היה אף
   * אלמנט שמתאים לו, ושום דבר לא טושטש.
   *
   * "פסקה" כאן אינה תלויה באתר: האב הקרוב ביותר של הטקסט שאינו
   * אלמנט בתוך שורה. בפועל זו פסקה, שורה ברשימה, כותרת, תא בטבלה או
   * קטע קוד.
   */
  var BLOCK_TAGS = {
    P: 1, LI: 1, H1: 1, H2: 1, H3: 1, H4: 1, H5: 1, H6: 1, PRE: 1,
    BLOCKQUOTE: 1, TD: 1, TH: 1, DD: 1, DT: 1, FIGCAPTION: 1, SUMMARY: 1
  };

  // טקסט שאינו נבדק: מה שהמשתמש מקליד, קוד של הדף, והכיתובים של התוסף עצמו.
  var SKIP_SELECTOR =
    'script, style, noscript, textarea, input, ' +
    '[contenteditable=""], [contenteditable="true"], ' +
    '.' + PLACEHOLDER_CLASS + ', .' + BLUR_OVERLAY_CLASS;

  var blockCache = new WeakMap();

  function isBlock(el) {
    if (BLOCK_TAGS[el.tagName]) return true;
    var known = blockCache.get(el);
    if (known !== undefined) return known;
    var display = getComputedStyle(el).display;
    var block = display.indexOf('inline') !== 0 && display !== 'contents';
    blockCache.set(el, block);
    return block;
  }

  function paragraphOf(node) {
    var el = node.nodeType === 3 ? node.parentElement : node;
    while (el && el !== document.body && el !== document.documentElement) {
      if (isBlock(el)) return el;
      el = el.parentElement;
    }
    return null;
  }

  /*
   * הטקסט של הפסקה עצמה, בלי פסקאות שבתוכה.
   *
   * שורה ברשימה יכולה להכיל רשימה פנימית. כל קטע טקסט נזקף רק
   * לפסקה הקרובה אליו, כדי שמילה בשורה פנימית לא תטשטש את כל מה
   * שמעליה. שבירת שורה נספרת כרווח, כדי ששתי מילים משני צידיה לא
   * יתחברו למילה אחת.
   */
  function ownText(block) {
    var walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    var parts = [];
    var node;
    while ((node = walker.nextNode())) {
      if (node.nodeType === 1) {
        if (node.tagName === 'BR') parts.push('\n');
        continue;
      }
      if (paragraphOf(node) === block) parts.push(node.nodeValue);
    }
    return parts.join('');
  }

  function blurBlock(block) {
    if (!block || block.classList.contains(BLUR_CLASS)) return;
    block.classList.add(BLUR_CLASS);

    var overlay = document.createElement('div');
    overlay.className = BLUR_OVERLAY_CLASS;
    overlay.dir = 'rtl';
    overlay.textContent = '🛡️ Filter+\u200E: תוכן הוסתר';
    block.style.position = block.style.position || 'relative';
    block.appendChild(overlay);
  }

  /*
   * תשובה שעוד נכתבת.
   *
   * התשובה מגיעה חלקים חלקים, ומילה תמימה נראית לרגע כמילה חסומה:
   * "analysis" מופיעה קודם כ-"anal". התאמה שנגמרת בדיוק בסוף הטקסט
   * נבדקת שוב אחרי שהכתיבה נרגעת, ורק אז מטושטשת.
   */
  var SETTLE_MS = 1500;
  var lastChange = new WeakMap();
  var recheck = new Set();
  var recheckTimer = null;

  function checkBlock(block) {
    if (!blockedRe || !block) return;
    if (block.closest('.' + BLUR_CLASS) || block.closest(SKIP_SELECTOR)) return;

    var text = ownText(block);
    var m = blockedRe.exec(text);
    if (!m) return;

    var atTail = text.slice(m.index + m[0].length).trim() === '';
    var changed = lastChange.get(block) || 0;
    if (atTail && Date.now() - changed < SETTLE_MS) {
      recheck.add(block);
      if (!recheckTimer) {
        recheckTimer = setTimeout(function () {
          recheckTimer = null;
          var blocks = Array.from(recheck);
          recheck.clear();
          for (var i = 0; i < blocks.length; i++) {
            if (document.body.contains(blocks[i])) checkBlock(blocks[i]);
          }
        }, SETTLE_MS + 100);
      }
      return;
    }

    blurBlock(block);
  }

  /* ─── סריקת טקסט ─── */

  var scanTimer = null;
  var dirtyNodes = new Set();

  function scheduleScan() {
    if (scanTimer) return;
    scanTimer = setTimeout(function () {
      scanTimer = null;
      flushScan();
    }, 300);
  }

  /** כל הפסקאות שיש בהן טקסט, מתחת לאלמנט נתון. */
  function paragraphsUnder(root, into) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue.trim()) continue;
      var block = paragraphOf(node);
      if (block) into.add(block);
    }
  }

  function flushScan() {
    if (!blockedRe) { dirtyNodes.clear(); return; }

    var now = Date.now();
    var blocks = new Set();

    dirtyNodes.forEach(function (node) {
      if (!document.body.contains(node)) return;

      // הפסקה שהשינוי נמצא בה, וכל פסקה שנוספה יחד איתו.
      var own = paragraphOf(node);
      if (own) { blocks.add(own); lastChange.set(own, now); }

      if (node.nodeType === 1) paragraphsUnder(node, blocks);
    });
    dirtyNodes.clear();

    blocks.forEach(checkBlock);
  }

  function rescanText() {
    if (!blockedRe || !document.body) return;
    var blocks = new Set();
    paragraphsUnder(document.body, blocks);
    blocks.forEach(checkBlock);
  }

  /* ─── עיבוד תמונות ─── */

  function processImg(img) {
    if (!active || img.dataset.filterplusAiHidden) return;
    if (img.complete && img.naturalWidth > 0) {
      if (!isUiImage(img) && isContentSize(img)) hideElement(img);
      return;
    }
    img.addEventListener('load', function handler() {
      img.removeEventListener('load', handler);
      if (!active) return;
      if (!isUiImage(img) && isContentSize(img)) hideElement(img);
    });
  }

  function processCanvas(canvas) {
    if (!active || canvas.dataset.filterplusAiHidden) return;
    if (isContentSize(canvas) && !canvas.closest('nav, header, [role="banner"]')) {
      hideElement(canvas);
    }
  }

  function processVideo(video) {
    if (!active || video.dataset.filterplusAiHidden) return;
    if (isContentSize(video) && !video.closest('nav, header, [role="banner"]')) {
      hideElement(video);
    }
  }

  function processNode(node) {
    if (node.nodeType === 3) {
      if (blockedRe) { dirtyNodes.add(node); scheduleScan(); }
      return;
    }
    if (node.nodeType !== 1) return;

    var tag = node.tagName;
    if (tag === 'IMG') processImg(node);
    else if (tag === 'CANVAS') processCanvas(node);
    else if (tag === 'VIDEO') processVideo(node);

    var imgs = node.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) processImg(imgs[i]);
    var canvases = node.querySelectorAll('canvas');
    for (var j = 0; j < canvases.length; j++) processCanvas(canvases[j]);
    var videos = node.querySelectorAll('video');
    for (var k = 0; k < videos.length; k++) processVideo(videos[k]);

    if (blockedRe) { dirtyNodes.add(node); scheduleScan(); }
  }

  function processAll() {
    var imgs = document.querySelectorAll('img');
    for (var i = 0; i < imgs.length; i++) processImg(imgs[i]);
    var canvases = document.querySelectorAll('canvas');
    for (var j = 0; j < canvases.length; j++) processCanvas(canvases[j]);
    var videos = document.querySelectorAll('video');
    for (var k = 0; k < videos.length; k++) processVideo(videos[k]);
    rescanText();
  }

  /* ─── MutationObserver ─── */

  var observer;
  function observe() {
    if (observer) return;
    observer = new MutationObserver(function (mutations) {
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === 'characterData') {
          if (blockedRe && m.target) { dirtyNodes.add(m.target); scheduleScan(); }
          continue;
        }
        var added = m.addedNodes;
        for (var j = 0; j < added.length; j++) processNode(added[j]);
      }
    });
    var target = document.body || document.documentElement;
    observer.observe(target, { childList: true, subtree: true, characterData: true });
  }

  /* ─── תקשורת עם background ─── */

  chrome.runtime.sendMessage({ type: 'filterplus-get-config' }, function (resp) {
    if (chrome.runtime.lastError || !resp) return;
    if (resp.aiSafeMode) init(resp.aiBlockedKeywords);
  });

  chrome.runtime.onMessage.addListener(function (msg) {
    if (msg.type === 'filterplus-config') {
      if (msg.config.aiSafeMode) init(msg.config.aiBlockedKeywords);
      else disable();
    }
  });
})();
