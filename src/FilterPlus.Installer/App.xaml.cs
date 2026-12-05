using System.Runtime.Versioning;
using System.Windows;

using FilterPlus.Installer.Views;

namespace FilterPlus.Installer;

/// <summary>
/// נקודת הכניסה הגרפית.
///
/// היא אינה מוגדרת כ-StartupUri בקובץ ה-XAML, כי החלון צריך את
/// האסימון לפני שהוא נבנה — וכשאין אסימון, המסך הראשון הוא בכלל
/// אחר: בחירה בין הזנת הקוד לבין חסימה מוחלטת בלי חשבון.
/// </summary>
[SupportedOSPlatform("windows")]
public partial class App : Application
{
    private readonly string[] _args;

    public App(string[] args) => _args = args;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);

        var token = InstallEngine.FindToken(_args);

        /*
         * מחשב שכבר רשום מדלג על השאלה.
         *
         * הקוד נדרש לרישום ראשון בלבד. שדרוג אינו רישום — הזהות
         * כבר קיימת בקובץ המצב, וההתקנה אינה נוגעת בו. בקשת קוד
         * כאן שלחה את המשתמש לחפש קישור שאין לו שום צורך בו.
         */
        var upgrade = token is null && InstallEngine.IsAlreadyEnrolled();

#if DEBUG
        // לתצוגה בלבד, ורק בבניית פיתוח: מסך ההתקנה הראשונה גם במחשב שכבר רשום
        if (_args.Contains("--fresh")) upgrade = false;
#endif

        if (upgrade) token = "";

        // אין קוד וזו התקנה ראשונה. שואלים, במקום להיכשל.
        var uninstallPolicy = "";
        var networkFloor = "";

        if (token is null)
        {
            var chooser = new ChooseModeWindow();

#if DEBUG
            // לתצוגה בלבד: ‎--page network / uninstall / seal
            var page = Array.IndexOf(_args, "--page");

            if (page >= 0 && page + 1 < _args.Length) chooser.Preview(_args[page + 1]);
#endif

            chooser.ShowDialog();

            switch (chooser.Mode)
            {
                case ChosenMode.Enroll:
                    token = chooser.Token;
                    uninstallPolicy = chooser.UninstallPolicy;
                    networkFloor = chooser.NetworkFloor;
                    break;

                case ChosenMode.Seal:
                    /*
                     * מחרוזת ריקה, ולא null.
                     *
                     * ההבחנה נושאת משמעות: null פירושו "לא נבחר
                     * דבר", וריק פירושו "נבחר במפורש להתקין בלי
                     * חשבון". איחוד השניים היה הופך שכחה לבחירה.
                     */
                    token = "";
                    break;

                default:
                    Shutdown(2);
                    return;
            }
        }

        var server = InstallEngine.FindServer(_args);

        /*
         * רישיון פנוי, לפני שנוגעים במחשב.
         *
         * רק ברישום ראשון עם קוד: שדרוג אינו רישום, והתקנה בלי חשבון
         * אינה תופסת רישיון. הבדיקה רצה ב-Task.Run כדי לא להיתקע על
         * הקשר הסנכרון של WPF.
         *
         * שאלה ולא עצירה. מחשב שכבר רשום ומותקן מחדש אינו תופס
         * רישיון נוסף, והשרת אינו יכול לדעת זאת בשלב הזה.
         */
        if (!upgrade && token.Length > 0)
        {
            var enrollToken = token;

            var problem = Task.Run(() => InstallEngine.CheckLicenseAsync(server, enrollToken))
                .GetAwaiter().GetResult();

            if (problem is not null)
            {
                var answer = MessageBox.Show(
                    problem + "\n\n"
                        + "אם ממשיכים, התוכנה תותקן אך המחשב לא יירשם בחשבון עד שיתפנה רישיון."
                        + "\n\nלהמשיך בהתקנה בכל זאת?",
                    "Filter+ · לא ניתן לרשום את המחשב",
                    MessageBoxButton.YesNo,
                    MessageBoxImage.Warning,
                    MessageBoxResult.No,
                    MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign);

                if (answer != MessageBoxResult.Yes)
                {
                    Shutdown(3);
                    return;
                }
            }
        }

        var window = new InstallWindow(
            token, server, upgrade, uninstallPolicy, networkFloor);

        window.ShowDialog();

        Shutdown(window.ExitCode);
    }
}
