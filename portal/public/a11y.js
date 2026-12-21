/*
 * תפריט הנגישות של דפי המסמכים (פרטיות, תנאי שימוש, נגישות).
 *
 * אותן ארבע התאמות, אותו מפתח באחסון ואותן מחלקות על <html> כמו
 * התפריט של האתר (src/components/A11yMenu.tsx), כך שמי שבחר ניגודיות
 * גבוהה בדף הבית מקבל אותה גם כאן, ולהפך. שינוי באחד מחייב שינוי בשני.
 *
 * הדפים האלה נקראים גם בלי JavaScript: בלי הסקריפט חסר רק הכפתור.
 */
(function () {
  "use strict";

  var KEY = "filterplus.a11y";
  var TEXT_LABEL = ["רגיל", "גדול", "גדול מאוד"];

  function read() {
    try {
      var p = JSON.parse(window.localStorage.getItem(KEY) || "{}") || {};

      return {
        text: p.text === 1 || p.text === 2 ? p.text : 0,
        contrast: p.contrast === true,
        links: p.links === true,
        motion: p.motion === true,
      };
    } catch (e) {
      // אחסון חסום או ערך פגום: מתנהגים כאילו לא נבחר דבר.
      return { text: 0, contrast: false, links: false, motion: false };
    }
  }

  function apply(p) {
    var c = document.documentElement.classList;

    c.toggle("a11y-text-1", p.text === 1);
    c.toggle("a11y-text-2", p.text === 2);
    c.toggle("a11y-contrast", p.contrast);
    c.toggle("a11y-links", p.links);
    c.toggle("a11y-no-motion", p.motion);
  }

  var prefs = read();

  // לפני הציור הראשון, כדי שלא יהיה הבזק של הערכה הרגילה.
  apply(prefs);

  function el(tag, attrs, text) {
    var node = document.createElement(tag);

    for (var name in attrs) node.setAttribute(name, attrs[name]);
    if (text) node.textContent = text;

    return node;
  }

  function build() {
    var wrap = el("div", { class: "a11y" });

    var toggle = el("button", {
      type: "button",
      class: "a11y-toggle",
      "aria-label": "תפריט נגישות",
      "aria-expanded": "false",
      "aria-controls": "a11y-panel",
    });

    toggle.innerHTML =
      '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<circle cx="12" cy="4.6" r="1.7" fill="currentColor" stroke="none"/>' +
      '<path d="M5 8.6c4.6 1.2 9.4 1.2 14 0"/><path d="M12 9.6v5"/>' +
      '<path d="M12 14.6l-3.2 6"/><path d="M12 14.6l3.2 6"/></svg>';

    var panel = el("div", {
      class: "a11y-panel",
      id: "a11y-panel",
      role: "group",
      "aria-label": "התאמות נגישות",
      hidden: "",
    });

    panel.appendChild(el("p", { class: "a11y-title" }, "נגישות"));

    var row = el("div", { class: "a11y-row" });
    row.appendChild(el("span", { id: "a11y-text-label" }, "גודל טקסט"));

    var seg = el("div", { class: "a11y-seg", role: "group", "aria-labelledby": "a11y-text-label" });

    var sizes = TEXT_LABEL.map(function (label, index) {
      var b = el("button", { type: "button" }, label);

      b.addEventListener("click", function () { update({ text: index }); });
      seg.appendChild(b);

      return b;
    });

    row.appendChild(seg);
    panel.appendChild(row);

    var switches = [
      ["contrast", "ניגודיות גבוהה"],
      ["links", "הדגשת קישורים"],
      ["motion", "עצירת תנועה"],
    ].map(function (pair) {
      var b = el("button", { type: "button", class: "a11y-switch" }, pair[1]);

      b.addEventListener("click", function () {
        var change = {};

        change[pair[0]] = !prefs[pair[0]];
        update(change);
      });

      panel.appendChild(b);

      return { key: pair[0], button: b };
    });

    var foot = el("div", { class: "a11y-foot" });
    var reset = el("button", { type: "button", class: "a11y-reset" }, "איפוס");

    reset.addEventListener("click", function () {
      update({ text: 0, contrast: false, links: false, motion: false });
    });

    foot.appendChild(reset);
    panel.appendChild(foot);

    wrap.appendChild(toggle);
    wrap.appendChild(panel);

    function paint() {
      sizes.forEach(function (b, index) {
        b.setAttribute("aria-pressed", String(prefs.text === index));
      });

      switches.forEach(function (s) {
        s.button.setAttribute("aria-pressed", String(prefs[s.key]));
      });

      reset.disabled = !(prefs.text !== 0 || prefs.contrast || prefs.links || prefs.motion);
    }

    function update(change) {
      for (var name in change) prefs[name] = change[name];

      apply(prefs);
      paint();

      try {
        window.localStorage.setItem(KEY, JSON.stringify(prefs));
      } catch (e) {
        // ההתאמה חלה גם כשאי אפשר לשמור אותה; היא רק לא תישמר לביקור הבא.
      }
    }

    function setOpen(open) {
      panel.hidden = !open;
      toggle.setAttribute("aria-expanded", String(open));
    }

    toggle.addEventListener("click", function () { setOpen(panel.hidden); });

    // Escape ולחיצה מחוץ לתפריט סוגרים אותו, והמיקוד חוזר לכפתור.
    document.addEventListener("keydown", function (event) {
      if (event.key !== "Escape" || panel.hidden) return;

      setOpen(false);
      toggle.focus();
    });

    document.addEventListener("pointerdown", function (event) {
      if (!panel.hidden && !wrap.contains(event.target)) setOpen(false);
    });

    paint();
    document.body.appendChild(wrap);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", build);
  } else {
    build();
  }
})();
