using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Windows;
using FilterPlus.Core.Models;
using FilterPlus.TrayApp.Rendering;
using FilterPlus.TrayApp.Views;
using Application = System.Windows.Application;
using MessageBox = System.Windows.MessageBox;
using MouseButtons = System.Windows.Forms.MouseButtons;

namespace FilterPlus.TrayApp.Services;

/// <summary>
/// מנהל את אייקון המגש: צבע לפי סטטוס, תפריט בעברית, והתראות על שינוי מצב.
///
/// האייקונים מצוירים בקוד ולא נטענים מקבצים, כדי שלא תהיה תלות במשאבים
/// חיצוניים שאפשר למחוק.
/// </summary>
public sealed partial class TrayIconHost : IDisposable
{
    private readonly NotifyIcon _icon;
    private readonly StatusPoller _poller;
    private readonly Dictionary<SecurityStatus, Icon> _icons = new();

    private StatusWindow? _window;
    private SecurityStatus _lastStatus = SecurityStatus.Unknown;

    /// <summary>היום שבו הוצגה לאחרונה אזהרה על חסימה מתקרבת. פעם ביום לכל היותר.</summary>
    private DateTime _lastLicenseWarning = DateTime.MinValue;

    public TrayIconHost(StatusPoller poller)
    {
        _poller = poller;

        BuildIcons();

        _icon = new NotifyIcon
        {
            Icon = _icons[SecurityStatus.Unknown],
            Visible = true,
            Text = "FilterPlus",
            ContextMenuStrip = BuildMenu()
        };

        /*
         * לחיצה בודדת, לא רק כפולה.
         *
         * אייקון מגש הוא כפתור: אדם לוחץ עליו פעם אחת ומצפה שייפתח.
         * לחיצה כפולה בלבד נראית כמו תוכנה שלא הגיבה, והמשתמש לוחץ
         * שוב — כלומר מקבל לחיצה כפולה במקרה, ולא מפני שידע.
         *
         * MouseClick ולא Click, כדי להבדיל בין הכפתור השמאלי לימני:
         * הימני פותח את התפריט, ושניהם יחד היו נפתחים בבת אחת.
         */
        _icon.MouseClick += (_, e) =>
        {
            if (e.Button == MouseButtons.Left) ShowStatusWindow();
        };

        _icon.DoubleClick += (_, _) => ShowStatusWindow();

        /*
         * להעלות את האייקון משורת ההסתר, פעם אחת.
         *
         * Windows יוצרת את רשומת האייקון רק אחרי שהוא הוצג בפועל,
         * ולכן זה קורה כאן ולא לפני יצירת ה-NotifyIcon. בהתקנה
         * ראשונה הרשומה עוד לא קיימת וההעלאה תקרה בהפעלה הבאה.
         */
        IconVisibility.EnsureVisible();

        _poller.StatusChanged += OnStatusChanged;
    }

    // ------------------------------------------------------------ תפריט

    private ContextMenuStrip BuildMenu()
    {
        var menu = new ContextMenuStrip
        {
            RightToLeft = RightToLeft.Yes,
            ShowImageMargin = false
        };

        menu.Items.Add("הצג מצב חיבור", null, (_, _) => ShowStatusWindow());
        menu.Items.Add("בדוק ועדכן עכשיו", null, (_, _) => RunCheck());
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("אודות FilterPlus", null, (_, _) => ShowAbout());

        return menu;
    }

    public void ShowStatusWindow()
    {
        Application.Current.Dispatcher.Invoke(() =>
        {
            if (_window is not { IsLoaded: true })
            {
                _window = new StatusWindow(_poller);
                _window.Show();
            }

            BringToFront(_window);
        });
    }

    /// <summary>
    /// פותח את חלון המצב ומריץ בו את הבדיקה המלאה.
    ///
    /// הבדיקה רצה בחלון ולא בבלון: היא מדווחת כמה שורות על מה
    /// שנעשה, ובלון מציג אחת ונעלם.
    /// </summary>
    public void RunCheck()
    {
        ShowStatusWindow();

        Application.Current.Dispatcher.BeginInvoke(async () =>
        {
            if (_window is { IsLoaded: true } window) await window.RunCheckAsync();
        });
    }

    /// <summary>
    /// מביא את החלון לחזית באמת.
    ///
    /// Activate לבדו אינו מספיק, ובכוונת Windows: מערכת ההפעלה מונעת
    /// מתהליך שאינו בחזית לגנוב את הפוקוס, כדי שחלונות לא יקפצו
    /// באמצע הקלדה. התוצאה כאן הייתה חלון שנפתח בשורת המשימות
    /// ומהבהב, במקום להיפתח מול המשתמש שהרגע לחץ עליו.
    ///
    /// הרמת Topmost לרגע ושחרורה מיד היא הדרך המקובלת לעקוף את זה
    /// בלי P/Invoke: היא מציבה את החלון מעל, והורדתה מיד אחר כך
    /// מחזירה אותו להתנהגות רגילה כדי שלא יישאר תקוע מעל הכול.
    ///
    /// הסדר חשוב: קודם משחזרים ממוזער, אחר כך מציגים, ורק אז
    /// מפעילים. הפעלה על חלון ממוזער אינה עושה דבר.
    /// </summary>
    private static void BringToFront(Window window)
    {
        if (window.WindowState == WindowState.Minimized)
            window.WindowState = WindowState.Normal;

        window.Show();

        var wasTopmost = window.Topmost;

        window.Topmost = true;
        window.Topmost = wasTopmost;

        window.Activate();
        window.Focus();
    }

    private void ShowAbout() =>
        MessageBox.Show(
            "FilterPlus — שמירה על גלישה מסוננת\n\n" +
            "FilterPlus בודק שהמחשב מחובר דרך אינטרנט מסונן ומאושר.\n" +
            "כדי להסיר את התוכנה צריך קוד חד-פעמי מהמוקד.",
            "אודות FilterPlus",
            MessageBoxButton.OK,
            MessageBoxImage.Information);

    // ------------------------------------------------------------ סטטוס

    /*
     * לשרשור הממשק, תמיד.
     *
     * האירוע מגיע משרשור הדגימה, ו-NotifyIcon אינו בטוח לשרשורים:
     * החלפת האייקון משם נוגעת בחלון ששייך לשרשור אחר. לרוב זה
     * עובד, ולפעמים לא — ו"לפעמים" הוא בדיוק מה שאי אפשר לאבחן.
     */
    private void OnStatusChanged(StatusSnapshot snapshot)
    {
        var dispatcher = Application.Current?.Dispatcher;

        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            dispatcher.BeginInvoke(() => OnStatusChanged(snapshot));
            return;
        }

        try
        {
            _icon.Icon = _icons[snapshot.Status];

            // מגבלת מערכת: הטקסט של אייקון מגש מוגבל ל-63 תווים
            _icon.Text = TrayText.Tooltip(snapshot);

            if (snapshot.Status != _lastStatus)
            {
                NotifyStatusChange(snapshot);
                _lastStatus = snapshot.Status;
            }

            NotifyUpcomingBlock(snapshot);
        }
        catch (Exception)
        {
            // אייקון המגש עשוי להיות בתהליך סגירה
        }
    }

    /// <summary>
    /// בונה את אייקון המגש מחדש.
    ///
    /// אייקון שנרשם אצל Explorer יכול להיעלם בלי שהתהליך ידע: אחרי
    /// שינה, אחרי פתיחת נעילה, או כשהמגש נבנה מחדש. הסרה והוספה הן
    /// הדרך היחידה לוודא שהוא שם — Shell_NotifyIcon אינו מציע "בדוק".
    /// </summary>
    public void Revive()
    {
        var dispatcher = Application.Current?.Dispatcher;

        if (dispatcher is not null && !dispatcher.CheckAccess())
        {
            dispatcher.BeginInvoke(Revive);
            return;
        }

        try
        {
            _icon.Visible = false;
            _icon.Visible = true;
        }
        catch (Exception ex)
        {
            TrayDiagnostics.Warn("icon-revive-failed", $"בניית אייקון המגש מחדש נכשלה: {ex.Message}");
        }
    }

    /// <summary>
    /// מזהיר את מי שיושב מול המחשב שהגלישה עומדת להיחסם.
    ///
    /// כשהמנוי של החשבון נגמר, השרת חוסם את המחשב לגלישה בסוף תקופת
    /// החסד, ושולח את המועד בכל פעימה. בעל החשבון מקבל על כך דוא"ל,
    /// אבל מי שנפגע מהחסימה הוא מי שעובד על המחשב, ולרוב זה אדם אחר.
    /// בלי האזהרה הזו הוא היה מגלה אותה כשהדפדפן מפסיק לעבוד.
    ///
    /// שבוע לפני, ופעם ביום: הודעה שקופצת בכל פעימה מלמדת להתעלם.
    /// אחרי שהחסימה חלה אין מה להזהיר; הודעת הנעילה הרגילה מציגה
    /// את הסיבה.
    /// </summary>
    private void NotifyUpcomingBlock(StatusSnapshot snapshot)
    {
        if (!snapshot.LicenseValid || snapshot.LicenseExpiresUtc is not { } blockAt) return;

        var left = blockAt - DateTimeOffset.UtcNow;

        if (left <= TimeSpan.Zero || left > TimeSpan.FromDays(7)) return;
        if (_lastLicenseWarning.Date == DateTime.Today) return;

        _lastLicenseWarning = DateTime.Today;

        var days = (int)Math.Ceiling(left.TotalDays);

        var when = days <= 1 ? "מחר" : $"בעוד {days} ימים";

        _icon.ShowBalloonTip(
            10000,
            "FilterPlus — המנוי הסתיים",
            $"{when} הגלישה במחשב הזה תיחסם לגמרי, עד לחידוש המנוי. יש לפנות למנהל החשבון.",
            ToolTipIcon.Warning);
    }

    /// <summary>
    /// מתריע רק על הרעה במצב. שיפור אינו מצדיק הפרעה למשתמש.
    /// </summary>
    private void NotifyStatusChange(StatusSnapshot snapshot)
    {
        var (title, icon) = snapshot.Status switch
        {
            SecurityStatus.Unfiltered => ("החיבור לא מסונן", ToolTipIcon.Error),
            SecurityStatus.LowFilter => ("הסינון חלקי", ToolTipIcon.Warning),
            SecurityStatus.Blocked => ("נעילת חירום פעילה", ToolTipIcon.Warning),
            SecurityStatus.Unknown => ("לא ידוע מה מצב ההגנה", ToolTipIcon.Warning),
            _ => ("", ToolTipIcon.Info)
        };

        if (string.IsNullOrEmpty(title)) return;

        _icon.ShowBalloonTip(6000, $"FilterPlus — {title}", snapshot.Headline, icon);
    }


    /*
     * הניסוח יושב ב-Core.
     *
     * הוא לוגיקה טהורה, והוא המקום היחיד שההורה קורא בלי שביקש —
     * ולכן דווקא הוא צריך להיות נבדק. פרויקט הבדיקות אינו יכול
     * להפנות ל-TrayApp בלי להתנגש ב-Application היחיד לכל AppDomain
     * שעליו רצות בדיקות האינסטולר.
     */
    public static string StatusText(SecurityStatus status) => TrayText.Status(status);

    public static Color StatusColor(SecurityStatus status) => ShieldRenderer.StatusColor(status);

    // ------------------------------------------------------------ ציור

    /// <summary>
    /// מצייר אייקון לכל סטטוס פעם אחת ושומר במטמון.
    /// הציור עצמו ב-ShieldRenderer, המשותף עם אייקון התוכנה ועם התג הצף.
    /// </summary>
    private void BuildIcons()
    {
        foreach (SecurityStatus status in Enum.GetValues<SecurityStatus>())
            _icons[status] = ShieldRenderer.RenderStatusIcon(status, 32);
    }

    public void Dispose()
    {
        _poller.StatusChanged -= OnStatusChanged;

        _icon.Visible = false;
        _icon.Dispose();

        foreach (var icon in _icons.Values)
            icon.Dispose();
    }
}
