/*
 * דף החסימה של הרשימה הלבנה.
 *
 * הדף אינו חוסם דבר: החסימה היא של הסוכן. הוא רק מחליף את שגיאת
 * הדפדפן בהסבר, ומאפשר לבקש אישור.
 *
 * הבקשה נשלחת כשאלת DNS. לדף אין ערוץ אל הסוכן, אבל כל שאלת DNS
 * במחשב ברשימה לבנה מגיעה לשרת השמות שלו. שאלה על
 *
 *     r-<אקראי>.<האתר>.ask.filterplus.co.il
 *
 * נרשמת שם כבקשה, ונענית "אין שם כזה". לכן ה-fetch שלמטה תמיד
 * נכשל, וזה תקין: מה שחשוב הוא שהשאלה נשאלה.
 */

(function () {
  var params = new URLSearchParams(location.search);
  var host = (params.get('h') || '').toLowerCase();
  var url = params.get('u') || '';

  // רק שם מתחם רגיל. הערך מגיע מכתובת הדף, וכל אחד יכול לכתוב אותה.
  var validHost = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)
    && host.length <= 200;

  var target = null;
  try {
    var parsed = new URL(url);
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        parsed.hostname.toLowerCase() === host) {
      target = parsed.href;
    }
  } catch (e) {}

  var hostBox = document.getElementById('host');
  var ask = document.getElementById('ask');

  if (validHost) {
    hostBox.textContent = host;
    document.title = 'Filter+ · ' + host + ' אינו מאושר';
  } else {
    hostBox.hidden = true;
    ask.hidden = true;
  }

  function goBack() {
    // שני צעדים: הצעד הקודם הוא דף השגיאה של הדפדפן, שהיה מחזיר לכאן.
    if (history.length > 2) history.go(-2);
    else window.close();
  }

  document.getElementById('back').addEventListener('click', goBack);
  document.getElementById('back2').addEventListener('click', goBack);

  document.getElementById('retry').addEventListener('click', function () {
    if (target) location.href = target;
    else if (validHost) location.href = 'https://' + host + '/';
  });

  ask.addEventListener('click', function () {
    if (!validHost) return;

    ask.disabled = true;

    var nonce = 'r-' + Math.random().toString(36).slice(2, 10);
    var name = nonce + '.' + host + '.ask.filterplus.co.il';

    var done = function () {
      document.getElementById('actions').hidden = true;
      document.getElementById('sent').hidden = false;
    };

    try {
      fetch('https://' + name + '/', { mode: 'no-cors', cache: 'no-store', credentials: 'omit' })
        .then(done, done);
    } catch (e) {
      done();
    }
  });
})();
