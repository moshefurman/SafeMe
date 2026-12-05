using System.Runtime.Versioning;
using System.Windows;

using FilterPlus.Core.Security;

namespace FilterPlus.Installer.Views;

/// <summary>מה המשתמש בחר במסך שאין בו קוד.</summary>
public enum ChosenMode
{
    Cancelled,

    /// <summary>קוד הוקלד. התקנה רגילה, מקושרת לחשבון.</summary>
    Enroll,

    /// <summary>חסימה מוחלטת בלי חשבון.</summary>
    Seal
}

/// <summary>
/// המסך שמוצג כשאין קוד התקנה.
///
/// שאלה אחת בכל מסך: הקוד, מה קורה ברשת חדשה, ואיך אפשר להסיר.
///
/// שתי הדרכים אינן שקולות, והמסך לא מתיימר שכן. הזנת הקוד היא
/// המסלול הרגיל, ולכן היא המסך הראשון עם הכפתור הראשי. החסימה
/// המוחלטת היא מסלול חד-כיווני, ולכן היא מסך נפרד שמגיעים אליו
/// בקישור, דורשת סימון מפורש, ואומרת במפורש שההסרה בתשלום.
///
/// אין כאן "האם אתה בטוח" נוסף אחרי הלחיצה. תיבת אישור שמופיעה
/// אחרי שכבר סימנת וכבר לחצת היא הרגל של ללחוץ "כן" בלי לקרוא, וזה
/// בדיוק מה שהופך אזהרה למיותרת.
/// </summary>
[SupportedOSPlatform("windows")]
public partial class ChooseModeWindow : Window
{
    public ChosenMode Mode { get; private set; } = ChosenMode.Cancelled;

    /// <summary>הקוד שהוקלד, כשנבחרה התקנה רגילה.</summary>
    public string Token { get; private set; } = "";

    /// <summary>
    /// מה נבחר לגבי אופן ההסרה: self_service או support_only.
    ///
    /// ריק במסלול החסימה המוחלטת — שם אין חשבון, ולכן אין הגדרה
    /// של דייר שאפשר לקבוע.
    /// </summary>
    public string UninstallPolicy { get; private set; } = "";

    /// <summary>
    /// הרף המתירני ביותר למדיניות הרשתות: strict, balanced או lenient.
    ///
    /// ריק במסלול החסימה המוחלטת — שם אין חשבון, ולכן אין מדיניות
    /// רשתות שאפשר לקבוע לה רף.
    /// </summary>
    public string NetworkFloor { get; private set; } = "";

    private enum Page { Code, Network, Uninstall, Seal }

    private Page _page = Page.Code;

    public ChooseModeWindow() => InitializeComponent();

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        DarkTitleBar.Apply(this);
    }

    // ---------------------------------------------------------------- מסכים

    /// <summary>מציג מסך אחד, ומתאים אליו את הכותרת ואת הכפתורים.</summary>
    private void Show(Page page)
    {
        _page = page;

        PageCode.Visibility = page == Page.Code ? Visibility.Visible : Visibility.Collapsed;
        PageNetwork.Visibility = page == Page.Network ? Visibility.Visible : Visibility.Collapsed;
        PageUninstall.Visibility = page == Page.Uninstall ? Visibility.Visible : Visibility.Collapsed;
        PageSeal.Visibility = page == Page.Seal ? Visibility.Visible : Visibility.Collapsed;

        var seal = page == Page.Seal;

        StepText.Visibility = seal ? Visibility.Collapsed : Visibility.Visible;
        StepText.Text = $"שלב {(int)page + 1} מתוך 3";

        (HeadTitle.Text, HeadSub.Text) = page switch
        {
            Page.Network => ("רשת חדשה", "מה יקרה כשהמחשב יתחבר לרשת שעוד לא אושרה"),
            Page.Uninstall => ("הסרת התוכנה", "איך יהיה אפשר להסיר את Filter+\u200E מהמחשב"),
            Page.Seal => ("חסימה מוחלטת, בלי חשבון", "המחשב הזה יישאר בלי אינטרנט"),
            _ => ("קוד ההתקנה", "הקוד מקשר את המחשב הזה לחשבון שלך"),
        };

        HeadTitle.Foreground = (System.Windows.Media.Brush)FindResource(seal ? "Danger" : "Fg");

        BackButton.Content = page == Page.Code ? "ביטול" : "חזרה";

        EnrollButton.Visibility = seal ? Visibility.Collapsed : Visibility.Visible;
        EnrollButton.Content = page == Page.Uninstall ? "התקן" : "המשך";
        SealButton.Visibility = seal ? Visibility.Visible : Visibility.Collapsed;

        // יציאה ממסך החסימה מבטלת את הסימון: אישור אינו נשמר לפעם הבאה
        if (!seal) SealConfirm.IsChecked = false;
    }

    private void OnOpenSealClick(object sender, RoutedEventArgs e) => Show(Page.Seal);

    private void OnBackClick(object sender, RoutedEventArgs e)
    {
        switch (_page)
        {
            case Page.Code:
                DialogResult = false;
                break;

            case Page.Uninstall:
                Show(Page.Network);
                break;

            default:
                Show(Page.Code);
                break;
        }
    }

    // ---------------------------------------------------------------- קוד

    /// <summary>
    /// בדיקת הקוד תוך כדי הקלדה.
    ///
    /// הבדיקה היא מבנית בלבד — היא מוודאת שהצורה נכונה, לא שהקוד
    /// קיים. אימות אמיתי דורש את השרת, וההודעה נזהרת לא להבטיח
    /// יותר ממה שהיא יודעת.
    /// </summary>
    private void OnTokenChanged(object sender, RoutedEventArgs e)
    {
        var raw = TokenBox.Text.Trim();

        if (raw.Length == 0)
        {
            EnrollButton.IsEnabled = false;
            TokenHint.Text = "הקוד מופיע במרכז הניהול, ליד כפתור ההורדה";

            return;
        }

        // המשתמש מדביק לעיתים את שם הקובץ כולו, או כתובת מהאתר.
        // חילוץ מנוסח כזה עדיף על הודעת שגיאה שנכונה טכנית וחסרת
        // תועלת מעשית.
        var token = InstallerToken.IsWellFormed(raw)
            ? raw
            : InstallerToken.FromFileName(raw);

        var valid = token is not null && InstallerToken.IsWellFormed(token);

        EnrollButton.IsEnabled = valid;
        Token = valid ? token!.ToUpperInvariant() : "";

        TokenHint.Text = valid
            ? "הקוד בנוי כשורה. הקישור לחשבון ייבדק מול השרת בזמן ההתקנה"
            : "הקוד אינו בנוי כשורה. הוא מתחיל ב-ENR ואחריו 24 תווים";
    }

    private void OnEnrollClick(object sender, RoutedEventArgs e)
    {
        // הכפתור הראשי מתקדם מסך אחר מסך, ומתקין רק מהאחרון
        if (_page == Page.Code)
        {
            Show(Page.Network);
            return;
        }

        if (_page == Page.Network)
        {
            Show(Page.Uninstall);
            return;
        }

        UninstallPolicy = SupportOnlyOption.IsChecked == true ? "support_only" : "self_service";

        /*
         * ברירת המחדל היא האמצעית, ולכן היא גם ענף ה-else.
         *
         * שרשרת שמסתיימת ב"מקל" הייתה הופכת תקלה בממשק לוויתור על
         * ההגנה, וזה הכיוון שאסור ליפול אליו בטעות.
         */
        NetworkFloor = FloorStrict.IsChecked == true ? "strict"
            : FloorLenient.IsChecked == true ? "lenient"
            : "balanced";
        Mode = ChosenMode.Enroll;
        DialogResult = true;
    }

    // ---------------------------------------------------------------- חסימה

    private void OnSealConfirmChanged(object sender, RoutedEventArgs e)
        => SealButton.IsEnabled = SealConfirm.IsChecked == true;

    private void OnSealClick(object sender, RoutedEventArgs e)
    {
        // הגנה כפולה. הכפתור מושבת בלי הסימון, וגם אם משהו בממשק
        // ישתבש — פעולה שאין ממנה חזרה לא תתחיל בלי אישור מפורש.
        if (SealConfirm.IsChecked != true) return;

        Mode = ChosenMode.Seal;
        DialogResult = true;
    }
#if DEBUG
    /// <summary>לתצוגה בלבד, ורק בבניית פיתוח: פותח את החלון ישר על מסך מסוים.</summary>
    internal void Preview(string page)
    {
        if (Enum.TryParse<Page>(page, ignoreCase: true, out var parsed)) Show(parsed);
    }
#endif
}
