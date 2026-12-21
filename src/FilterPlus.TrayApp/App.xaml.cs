using System.Windows;
using System.Windows.Markup;
using FilterPlus.TrayApp.Services;
using FilterPlus.TrayApp.Views;
using Application = System.Windows.Application;

namespace FilterPlus.TrayApp;

public partial class App : Application
{
    /// <summary>מונע ריבוי מופעים באותו סשן משתמש.</summary>
    private static Mutex? _instanceMutex;

    private TrayIconHost? _tray;
    private StatusPoller? _poller;
    private ServiceGuardian? _guardian;
    private StatusBadge? _badge;
    private BadgeKeeper? _keeper;

    protected override void OnStartup(StartupEventArgs e)
    {
        var previewIndex = Array.FindIndex(e.Args, a => a == "--preview");

        // תצוגה מקדימה רק מציירת תמונה ויוצאת, ולכן אינה מתחרה על המופע
        // היחיד. בלי זה אי אפשר היה להפיק אותה במחשב שהתוכנה רצה בו.
        if (previewIndex < 0)
        {
            // ה-Watchdog של השירות עלול להפעיל מופע נוסף לפני שהקודם נסגר לגמרי
            _instanceMutex = new Mutex(true, @"Local\FilterPlus.TrayApp.SingleInstance", out var isFirst);

            if (!isFirst)
            {
                Shutdown();
                return;
            }
        }

        // כל ממשקי FilterPlus בעברית, ולכן כיוון הפריסה הוא מימין לשמאל כברירת מחדל
        FrameworkElement.LanguageProperty.OverrideMetadata(
            typeof(FrameworkElement),
            new FrameworkPropertyMetadata(XmlLanguage.GetLanguage("he-IL")));

        base.OnStartup(e);

        // מצב תצוגה מקדימה: מרנדר את התג לתמונה ויוצא. משמש לבדיקה
        // ולתיעוד, ואינו מפעיל שירותי רקע.
        if (previewIndex >= 0)
        {
            var path = previewIndex + 1 < e.Args.Length
                ? e.Args[previewIndex + 1]
                : "badge-preview.png";

            Views.BadgePreview.Write(path);
            Shutdown();

            return;
        }

        _poller = new StatusPoller();
        _tray = new TrayIconHost(_poller);
        _guardian = new ServiceGuardian(_poller);

        // התג הצף הוא המחוון הראשי. אייקון המגש נשאר כגיבוי, כי
        // ב-Windows 11 הוא מוסתר כברירת מחדל מאחורי חץ.
        _badge = new StatusBadge(_poller);
        BadgeActions.ShowStatusWindow = () => _tray?.ShowStatusWindow();
        BadgeActions.RunCheck = () => _tray?.RunCheck();
        _badge.Show();

        /*
         * השומר: בודק כל כמה שניות שהתג באמת גלוי, מתקן, ורושם מה
         * הסתיר אותו. "האייקון נעלם" חזר בשטח בעוד התהליך חי — בלי
         * הרישום הזה אין דרך לדעת מה קרה בין לבין.
         */
        _keeper = new BadgeKeeper(_badge, _badge.Reposition, _badge.Relayout, _badge.HealSize);
        _keeper.Revived += () => _tray?.Revive();
        _keeper.Start();

        _poller.Start();
        _guardian.Start();
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _keeper?.Dispose();
        _badge?.ShutdownAndClose();
        _guardian?.Dispose();
        _poller?.Dispose();
        _tray?.Dispose();
        _instanceMutex?.Dispose();

        base.OnExit(e);
    }
}
