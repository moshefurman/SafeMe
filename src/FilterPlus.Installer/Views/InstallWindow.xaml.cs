using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Runtime.Versioning;
using System.Windows;
using System.Windows.Media;

namespace FilterPlus.Installer.Views;

/// <summary>
/// חלון ההתקנה.
///
/// שלושה מצבים באותו חלון ולא אשף רב-עמודים: לפני, התקדמות, תוצאה.
/// הכותרת שבראש התוכן היא שמתחלפת ביניהם, והחלון עצמו אינו משנה גודל.
/// למשתמש אין כאן החלטות לקבל — האסימון כבר בשם הקובץ, ואין מה
/// לבחור — ולכן אשף היה ארבע לחיצות "הבא" בלי תוכן.
/// </summary>
[SupportedOSPlatform("windows")]
public partial class InstallWindow : Window
{
    private readonly string _token;
    private readonly string _server;
    private readonly ObservableCollection<StepRow> _steps = [];
    private readonly ObservableCollection<DetailRow> _details = [];

    /// <summary>התקנה ללא חשבון: חסימה מוחלטת. שונה משדרוג.</summary>
    private readonly bool _sealed;

    /// <summary>מחשב שכבר רשום. אין רישום ואין חסימה.</summary>
    private readonly bool _upgrade;

    /// <summary>מה נבחר בהתקנה לגבי אופן ההסרה. ריק בשדרוג ובחסימה מוחלטת.</summary>
    private readonly string _uninstallPolicy;
    private readonly string _networkFloor;

    private bool _running;
    private bool _finished;

    public int ExitCode { get; private set; } = 1;

    public InstallWindow(
        string token, string server, bool upgrade = false, string uninstallPolicy = "",
        string networkFloor = "")
    {
        InitializeComponent();

        _token = token;
        _server = server;
        _upgrade = upgrade;
        _uninstallPolicy = uninstallPolicy;
        _networkFloor = networkFloor;

        // שדרוג אינו חסימה. איחוד השניים היה חוסם לחלוטין כל מחשב
        // מנוהל שמתעדכן.
        _sealed = !upgrade && string.IsNullOrWhiteSpace(token);

        if (_sealed)
        {
            // אין חשבון ואין שרת. הצגת כתובת שרת כאן הייתה שקר
            // קטן שמסתיר בדיוק את מה שהמשתמש צריך להבין.
            IntroPanel.Visibility = Visibility.Visible;

            AddDetail("חשבון", "ללא חשבון", color: (Brush)FindResource("Danger"));
            AddDetail("שרת", "אין — המחשב לא ידבר עם שום שרת");

            HeadTitle.Text = "המחשב ייחסם לחלוטין";
            HeadSub.Text = "כל התעבורה תיחסם — לא רק תוכן מסוים, אלא הכול";

            IntroBody.Text = "לא יהיה מרכז ניהול, לא יהיו דוחות, ולא יהיו הגדרות לשנות.";

            IntroSecondary.Text =
                "נדרשות הרשאות מנהל. אם סביבת ההרצה של Microsoft אינה מותקנת, "
                + "המתקין יוריד אותה עכשיו — אחרי החסימה לא תהיה דרך להוריד דבר.";

            IntroWarnTitle.Text = "ההסרה בתשלום";
            IntroWarnBody.Text =
                "קוד ההסרה נוצר מול המחשב הזה בלבד ואינו עובד על אחר. "
                + "יש להשיג אותו מהמוקד, וזו הדרך היחידה.";

            PrimaryButton.Content = "חסום את המחשב";
            PrimaryButton.Background = (Brush)FindResource("Danger");
        }
        else
        {
            if (upgrade)
            {
                HeadTitle.Text = "עדכון Filter+\u200E";
                HeadSub.Text = "המחשב כבר רשום, וההתקנה תעדכן את התוכנה";

                AddEnrollment(InstallEngine.ReadEnrollment());

                PrimaryButton.Content = "עדכן";
            }
            else
            {
                AddDetail("חשבון", InstallEngine.Mask(token), mono: true);
            }

            // כתובת השרת מעניינת רק כשהיא אינה הרגילה: בפיתוח ובבדיקות
            if (server != InstallEngine.DefaultServerUrl) AddDetail("שרת", server, ltr: true);
        }

        /*
         * אנטר מתקין, אך לעולם אינו חוסם.
         *
         * במסלול הרגיל זו התנהגות מתבקשת. במסלול החסימה המוחלטת
         * הכפתור הראשי הוא פעולה חד-כיוונית שאין ממנה חזרה, והקשה
         * מוסחת דעת אינה אישור. שם דורשים לחיצה.
         */
        PrimaryButton.IsDefault = !_sealed;

        StepList.ItemsSource = _steps;
        DetailList.ItemsSource = _details;
    }

    // ---------------------------------------------------------------- פרטים

    private void AddDetail(string label, string value, bool mono = false, bool ltr = false, Brush? color = null)
        => _details.Add(new DetailRow(
            label,
            value,
            color ?? (Brush)FindResource("Fg"),
            new FontFamily(mono ? "Consolas, Courier New" : "Segoe UI, Arial"),
            mono || ltr ? FlowDirection.LeftToRight : FlowDirection.RightToLeft,
            new Thickness(0, _details.Count == 0 ? 0 : 9, 0, 0)));

    /// <summary>
    /// פרטי הרישום של מחשב שכבר רשום.
    ///
    /// רק מה שהמחשב עצמו יודע: שמו, המזהה שקיבל ברישום, מתי הותקן
    /// ומתי דיבר עם השרת לאחרונה. שם החשבון אינו נשמר במחשב.
    /// </summary>
    private void AddEnrollment(EnrollmentInfo? info)
    {
        AddDetail("שם המחשב", Environment.MachineName, ltr: true);

        if (info is null)
        {
            // הקובץ קיים אך לא נקרא. שורה ריקה הייתה נראית כתקלה.
            AddDetail("רישום", "המחשב כבר רשום");
            return;
        }

        if (info.DeviceId is not { } id)
        {
            AddDetail("רישום", "מותקן בלי חשבון");
            AddDetail("הותקן", info.InstalledUtc.LocalDateTime.ToString("dd/MM/yyyy"), ltr: true);
            return;
        }

        AddDetail("מזהה המחשב", id.ToString("D")[..13].ToUpperInvariant(), mono: true);
        AddDetail("נרשם", info.InstalledUtc.LocalDateTime.ToString("dd/MM/yyyy"), ltr: true);

        AddDetail(
            "קשר אחרון עם השרת",
            info.LastServerContactUtc is { } seen ? seen.LocalDateTime.ToString("dd/MM/yyyy HH:mm") : "עדיין לא היה",
            ltr: info.LastServerContactUtc is not null);

        if (info.LicenseExpiresUtc is { } until)
        {
            AddDetail(
                "רישיון",
                (info.LicenseValid ? "בתוקף עד " : "לא בתוקף, עד ") + until.LocalDateTime.ToString("dd/MM/yyyy"));
        }
    }

    private sealed record DetailRow(
        string Label, string Value, Brush Color, FontFamily Font, FlowDirection Flow, Thickness Margin);

    // ---------------------------------------------------------------- מסגרת

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        DarkTitleBar.Apply(this);
    }

    // ---------------------------------------------------------------- פעולות

    private async void OnPrimaryClick(object sender, RoutedEventArgs e)
    {
        if (_finished)
        {
            Close();
            return;
        }

        if (_running) return;

        _running = true;

        IntroPanel.Visibility = Visibility.Collapsed;
        ProgressPanel.Visibility = Visibility.Visible;

        /*
         * פרטי החשבון יורדים מהמסך כשההתקנה מתחילה.
         *
         * במחשב שכבר רשום הם חמש שורות, ויחד איתם נשאר לשלבי ההתקנה
         * פס צר שצריך לגלול בו כדי לראות את השלב הנוכחי. הפרטים כבר
         * נקראו לפני הלחיצה, ומכאן מה שחשוב הוא ההתקדמות והתוצאה.
         */
        DetailBox.Visibility = Visibility.Collapsed;

        PrimaryButton.IsEnabled = false;
        PrimaryButton.Content = _sealed ? "חוסם..." : _upgrade ? "מעדכן..." : "מתקין...";

        HeadTitle.Text = _sealed ? "חוסם את המחשב" : _upgrade ? "מעדכן" : "מתקין";
        HeadSub.Text = "זה לוקח כדקה, אין לסגור את החלון";

        // הסגירה נחסמת בזמן ההתקנה: חצי התקנה גרועה מאין התקנה,
        // והיא המצב שקשה ביותר לתקן מרחוק.
        CloseButton.IsEnabled = false;

        _steps.Clear();

        AddStep(InstallStage.Runtime, "סביבת הרצה");
        AddStep(InstallStage.Payload, "פריסת קבצים");
        AddStep(InstallStage.Install, _sealed ? "החלת החסימה" : "התקנת השירות והרישום");

        var progress = new Progress<InstallProgress>(OnProgress);
        var engine = new InstallEngine(progress);

        InstallResult result;

        try
        {
            result = await engine.RunAsync(_token, _server, _upgrade, _uninstallPolicy, _networkFloor);
        }
        catch (Exception ex)
        {
            result = new InstallResult(1, ex.Message);
        }

        Finish(result);
    }

    private void OnCloseClick(object sender, RoutedEventArgs e) => Close();

    /// <summary>
    /// מונע סגירה באמצע.
    ///
    /// גם כפתור ה-X, לא רק "ביטול": חצי התקנה משאירה שירות רשום
    /// בלי קבצים, וזה בדיוק המצב שאין ממנו דרך חזרה בלי ידיים.
    /// </summary>
    protected override void OnClosing(CancelEventArgs e)
    {
        if (_running && !_finished) e.Cancel = true;

        base.OnClosing(e);
    }

    // ---------------------------------------------------------------- התקדמות

    private void OnProgress(InstallProgress progress)
    {
        var row = _steps.FirstOrDefault(s => s.Stage == progress.Stage);

        if (row is null) return;

        // כל שלב שהתחיל מסמן את הקודמים כגמורים. השרשור הזה חוסך
        // דיווח "סיימתי" נפרד לכל שלב, שהיה מכפיל את נקודות הדיווח
        // ואת ההזדמנויות לשכוח אחת מהן.
        foreach (var earlier in _steps.TakeWhile(s => s.Stage != progress.Stage))
            earlier.MarkDone();

        row.MarkActive(progress.Message);

        if (progress.Fraction is { } fraction)
        {
            Bar.IsIndeterminate = false;
            Bar.Value = fraction * 100;
        }
        else
        {
            Bar.IsIndeterminate = true;
        }
    }

    private void AddStep(InstallStage stage, string title) => _steps.Add(new StepRow(stage, title));

    // ---------------------------------------------------------------- סיום

    private void Finish(InstallResult result)
    {
        _finished = true;
        _running = false;
        ExitCode = result.ExitCode;

        ProgressPanel.Visibility = Visibility.Collapsed;
        ResultPanel.Visibility = Visibility.Visible;

        CloseButton.Visibility = Visibility.Collapsed;
        PrimaryButton.IsEnabled = true;
        PrimaryButton.Content = "סגור";

        // הכותרת נושאת את התוצאה, והשורה שמתחתיה מתפנה
        HeadSub.Visibility = Visibility.Collapsed;

        if (result.Succeeded)
        {
            ResultHint.Visibility = Visibility.Visible;

            if (_sealed)
            {
                HeadTitle.Text = "המחשב נחסם";

                ResultBody.Text =
                    "כל התעבורה חסומה. תג המצב בפינת המסך יראה את מצב החסימה.";

                ResultHintText.Text =
                    "להסרה: פתח את FilterPlus מתפריט התחל, קרא את קוד האתגר שיוצג, "
                    + "והתקשר למוקד. הקוד שיימסר לך תקף למחשב הזה בלבד.";

                return;
            }

            HeadTitle.Text = _upgrade ? "העדכון הושלם" : "ההתקנה הושלמה";

            ResultBody.Text =
                "תג המצב יופיע בפינת המסך תוך כמה שניות, והמחשב יופיע במרכז הניהול שלך.";

            ResultHintText.Text =
                "שתי המלצות שסוגרות את מה שהתוכנה אינה יכולה לסגור בעצמה: " +
                "הגדר סיסמה ל-BIOS ובטל אתחול מהתקן חיצוני, " +
                "וּודא שהחשבון שבו משתמשים במחשב ביום-יום הוא חשבון רגיל ולא חשבון מנהל של Windows, " +
                "כי משתמש עם הרשאות מנהל יכול לעקוף את ההגנה.";

            return;
        }

        HeadTitle.Text = "ההתקנה נכשלה";
        HeadTitle.Foreground = (Brush)FindResource("Danger");
        ResultBody.Text = result.Message;

        ResultHint.Visibility = Visibility.Visible;
        ResultHintText.Text = result.ExitCode == 3
            ? "אפשר להתקין את סביבת ההרצה ידנית ואז להריץ שוב את המתקין:\n"
              + InstallEngine.RuntimeDownloadPage
            : "לא בוצע שינוי קבוע במחשב. אפשר להריץ את המתקין שוב.";
    }

    // ---------------------------------------------------------------- שורה

    /// <summary>
    /// שורת שלב בתצוגה.
    ///
    /// מממשת INotifyPropertyChanged ידנית ולא דרך ספרייה: שלוש
    /// תכונות משתנות, ותלות נוספת במתקין היא תלות שצריך גם לארוז.
    /// </summary>
    private sealed class StepRow : INotifyPropertyChanged
    {
        private static readonly Brush Idle = new SolidColorBrush(System.Windows.Media.Color.FromRgb(0x95, 0xA1, 0xB2));
        private static readonly Brush Active = new SolidColorBrush(System.Windows.Media.Color.FromRgb(0x3B, 0x82, 0xF6));
        private static readonly Brush Done = new SolidColorBrush(System.Windows.Media.Color.FromRgb(0x22, 0xC5, 0x5E));
        private static readonly Brush Text = new SolidColorBrush(System.Windows.Media.Color.FromRgb(0xED, 0xF1, 0xF7));

        private string _glyph = "○";
        private string _detail = "";
        private Brush _color = Idle;
        private Brush _titleColor = Idle;

        public StepRow(InstallStage stage, string title)
        {
            Stage = stage;
            Title = title;
        }

        public InstallStage Stage { get; }
        public string Title { get; }

        public string Glyph { get => _glyph; private set => Set(ref _glyph, value); }
        public string Detail { get => _detail; private set => Set(ref _detail, value); }
        public Brush Color { get => _color; private set => Set(ref _color, value); }
        public Brush TitleColor { get => _titleColor; private set => Set(ref _titleColor, value); }

        public Visibility DetailVisibility =>
            string.IsNullOrEmpty(_detail) ? Visibility.Collapsed : Visibility.Visible;

        public void MarkActive(string detail)
        {
            Glyph = "◉";
            Color = Active;
            TitleColor = Text;
            Detail = detail;

            Raise(nameof(DetailVisibility));
        }

        public void MarkDone()
        {
            // שלב שכבר סומן כגמור אינו חוזר להיות פעיל
            if (Glyph == "✓") return;

            Glyph = "✓";
            Color = Done;
            TitleColor = Text;
        }

        public event PropertyChangedEventHandler? PropertyChanged;

        private void Set<T>(ref T field, T value, [System.Runtime.CompilerServices.CallerMemberName] string? name = null)
        {
            if (Equals(field, value)) return;

            field = value;
            Raise(name);
        }

        private void Raise(string? name)
            => PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
    }
}
