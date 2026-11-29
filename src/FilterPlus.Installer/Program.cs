using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

namespace FilterPlus.Installer;

/// <summary>
/// מתקין FilterPlus.
///
/// הרעיון שמאחורי כל התהליך: הקובץ שהמשתמש הוריד נקרא
/// FilterPlus-Setup-ENR-XXXX.exe, והאסימון שבשמו הוא שמקשר את המחשב
/// לחשבון. אין מה להקליד ואין מה להעתיק.
///
/// שני מסלולים, ואותו מנוע לשניהם:
///
/// בלי דגלים נפתח חלון. זה מה שהורה רואה, וזה מה שצריך להיראות
/// כמו תוכנה ולא כמו מסך שחור שנפתח לרגע.
///
/// עם ‎--quiet יש פלט טקסט בלבד, לפריסה מרוכזת ולבדיקות. שני
/// המסלולים מריצים את InstallEngine, ולכן אין מצב שאחד מהם מתקין
/// משהו קצת אחר.
/// </summary>
[SupportedOSPlatform("windows")]
public static class Program
{
    [STAThread]
    public static int Main(string[] args)
    {
        var quiet = args.Contains("--quiet") || args.Contains("--silent");

        return quiet ? RunConsole(args) : RunGui(args);
    }

    // ---------------------------------------------------------------- גרפי

    private static int RunGui(string[] args)
    {
        var app = new App(args);

        app.InitializeComponent();

        return app.Run();
    }

    // ---------------------------------------------------------------- שקט

    /*
     * הקובץ נבנה כ-WinExe, ולכן אין לו מסוף משלו — וזה בדיוק מה
     * שמונע את המסך השחור. במצב שקט הוא מתחבר למסוף של מי שהריץ
     * אותו, אם יש כזה. כשאין (הרצה ממשימה מתוזמנת, למשל) הכתיבה
     * פשוט נבלעת, וזה המצב הרצוי.
     */

    [DllImport("kernel32.dll")]
    private static extern bool AttachConsole(int processId);

    private const int AttachParentProcess = -1;

    private static int RunConsole(string[] args)
    {
        AttachConsole(AttachParentProcess);

        try
        {
            Console.OutputEncoding = Encoding.UTF8;
        }
        catch (IOException)
        {
            // אין מסוף מחובר. הפלט ייבלע, וזה תקין.
        }

        var token = InstallEngine.FindToken(args);

        /*
         * שדרוג אינו רישום.
         *
         * זה המסלול שהעדכון האוטומטי מריץ, והוא מריץ אותו בלי קוד —
         * כי אין לו קוד ואין לו צורך באחד. בלי ההבחנה הזו כל עדכון
         * יצא מכאן עם קוד 2, בשקט, ואיש לא היה יודע: המתקין ירד,
         * הופעל, נכשל, ונמחק.
         */
        var upgrade = token is null && InstallEngine.IsAlreadyEnrolled();

        if (upgrade)
        {
            Write("· המחשב כבר רשום. משדרג בלי רישום מחדש.");
            token = "";
        }

        if (token is null)
        {
            Write("✗ לא נמצא קוד התקנה.");
            Write("  שם הקובץ אמור להיות FilterPlus-Setup-ENR-XXXXXXXXXXXXXXXXXXXXXXXX.exe,");
            Write("  או שיש להעביר ‎--token ENR-...");

            return 2;
        }

        var server = InstallEngine.FindServer(args);

        Write($"FilterPlus · חשבון {InstallEngine.Mask(token)} · {server}");

        /*
         * רישיון פנוי. במסלול השקט רק מדווחים וממשיכים: אין כאן את מי
         * לשאול, והרישום עצמו ייבדק שוב בשרת.
         */
        if (!upgrade && token.Length > 0)
        {
            var problem = InstallEngine.CheckLicenseAsync(server, token).GetAwaiter().GetResult();

            if (problem is not null)
            {
                Write($"! {problem}");
                Write("  ההתקנה ממשיכה, אך המחשב לא יירשם בחשבון עד שיתפנה רישיון.");
            }
        }

        var progress = new Progress<InstallProgress>(p => Write($"  · {p.Message}"));
        var engine = new InstallEngine(progress);

        try
        {
            var result = engine.RunAsync(token, server, upgrade).GetAwaiter().GetResult();

            Write(result.Succeeded ? $"✓ {result.Message}" : $"✗ {result.Message}");

            return result.ExitCode;
        }
        catch (Exception ex)
        {
            Write($"✗ {ex.Message}");
            return 1;
        }
    }

    private static void Write(string text)
    {
        try { Console.WriteLine(text); }
        catch (IOException) { /* אין מסוף. */ }
    }
}
