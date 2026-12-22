using System.IO;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.Win32;
using FilterPlus.Core.Models;
using System.Windows.Threading;

using FilterPlus.TrayApp.Rendering;
using FilterPlus.TrayApp.Services;
using Color = System.Windows.Media.Color;
using Size = System.Windows.Size;

namespace FilterPlus.TrayApp.Views;

/// <summary>
/// תג צף שנצמד לפינת המסך ומראה בכל רגע אם המחשב מוגן.
///
/// למה בנוסף לאייקון המגש: אייקון במגש מוסתר כברירת מחדל ב-Windows 11,
/// והמשתמש צריך ללחוץ על חץ כדי לראות אותו. עקרון הנראות המלאה
/// (סעיף 1.1 באפיון) מחייב שמצב ההגנה יהיה גלוי בלי שום פעולה.
///
/// התג אינו נועל את המשתמש: אפשר להזיז אותו בין הפינות, להזיז אותו
/// הצידה לכמה שניות כשהוא מסתיר משהו, ולכווץ אותו
/// למגן בלבד. מה שאי אפשר זה לסגור אותו לגמרי, כי אז אובד כל הערך.
/// </summary>
public partial class StatusBadge : Window
{
    /// <summary>מרחק מקצה שטח העבודה. מספיק כדי לא להיצמד לשורת המשימות.</summary>
    private const double Margin = 10;

    /// <summary>תזוזה קטנה מזו נחשבת לחיצה ולא לגרירה.</summary>
    private const double DragThreshold = 5;

    /// <summary>
    /// כמה זמן התג נשאר במקום שאליו הוזז הצידה, לפני שהוא חוזר לפינה.
    /// מספיק כדי ללחוץ על מה שהיה מתחתיו, ולא כל כך ארוך שישכחו אותו שם.
    /// </summary>
    private static readonly TimeSpan AsideTime = TimeSpan.FromSeconds(8);

    private readonly StatusPoller _poller;
    private readonly BadgeSettings _settings;

    /// <summary>פועל כל עוד התג מוזז הצידה. כשהוא מסתיים, התג חוזר לפינה.</summary>
    private readonly DispatcherTimer _asideTimer = new() { Interval = AsideTime };

    /// <summary>משך ההחלקה חזרה לפינה. קצר: זו תנועה שרואים, לא שמחכים לה.</summary>
    private static readonly TimeSpan GlideTime = TimeSpan.FromMilliseconds(350);

    /// <summary>מתי התחילה ההחלקה חזרה, ומאיפה. null כשאין החלקה.</summary>
    private (DateTime Start, double Left, double Top)? _glide;

    private bool _shuttingDown;

    private readonly bool _previewOnly;

    public StatusBadge(StatusPoller poller, bool previewOnly = false)
    {
        InitializeComponent();

        _poller = poller;
        _previewOnly = previewOnly;
        _settings = previewOnly ? new BadgeSettings() : BadgeSettings.Load();

        ApplyCollapsedState();

        // במצב תצוגה מקדימה אין מנוי לאירועים ואין קיבוע מיקום:
        // החלון לעולם אינו מוצג, רק מרונדר לתמונה
        if (previewOnly)
        {
            Render(_poller.Current);
            return;
        }

        /*
         * המנוי נרשם לפני הציור הראשון, ולא אחריו.
         *
         * בסדר ההפוך נפתח חלון מרוץ: התג נוצר עם עליית התוכנה, לפני
         * שהשירות הספיק לענות, וצייר תמונה ריקה. אם התשובה הראשונה
         * הגיעה בין הציור להרשמה — היא אבדה, ולא הייתה עוד "שינוי"
         * שיפעיל ציור נוסף.
         *
         * זה מה שנראה בשטח: אחרי עדכון או אתחול התג עלה בלי שם
         * הספק, והופיע רק אחרי כיווץ והרחבה — כלומר רק אחרי שמשהו
         * אילץ ציור מחדש.
         */
        _poller.StatusChanged += OnStatusChanged;

        Render(_poller.Current);

        // שטח העבודה משתנה כשמחברים מסך, מסובבים אותו, או כששורת
        // המשימות עוברת צד. בלי זה התג נשאר תלוי באוויר.
        SystemEvents.DisplaySettingsChanged += OnDisplayChanged;

        /*
         * וציור נוסף כשהחלון נטען.
         *
         * רשת ביטחון למקרה שהתשובה הראשונה הגיעה בזמן שהחלון עוד
         * לא היה מוכן להציג. ציור מיותר עולה כלום.
         */
        Loaded += (_, _) =>
        {
            Relayout("עלייה");
            Reposition();
        };
        // תג שהוזז הצידה לא נמשך חזרה רק כי הטקסט שלו התחלף
        SizeChanged += (_, _) =>
        {
            if (_asideTimer.IsEnabled) KeepInsideWorkArea();
            else if (_glide is null) Reposition();
        };

        _asideTimer.Tick += (_, _) => GlideHome();
    }

    /// <summary>
    /// מרנדר את התג לתמונה בלי להציג אותו. הפריסה מחושבת ידנית,
    /// כי חלון שלא הוצג מעולם אין לו גודל בפועל.
    /// </summary>
    internal BitmapSource RenderPreview(StatusSnapshot snapshot, bool collapsed, double dpi)
    {
        _settings.Collapsed = collapsed;

        ApplyCollapsedState();
        Render(snapshot);

        var root = (FrameworkElement)Content;

        root.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        root.Arrange(new Rect(root.DesiredSize));
        root.UpdateLayout();

        var scale = dpi / 96.0;

        var target = new RenderTargetBitmap(
            (int)Math.Ceiling(root.DesiredSize.Width * scale),
            (int)Math.Ceiling(root.DesiredSize.Height * scale),
            dpi, dpi, PixelFormats.Pbgra32);

        target.Render(root);
        target.Freeze();

        return target;
    }

    // ---------------------------------------------------------------- מיקום

    private void OnDisplayChanged(object? sender, EventArgs e) =>
        Dispatcher.BeginInvoke(Reposition);

    internal void Reposition()
    {
        /*
         * מדידה מחדש לפני חישוב המיקום.
         *
         * ActualWidth משקף את הפריסה האחרונה שהושלמה, ולא את מה
         * שהשתנה זה עתה. כיווץ והרחבה משנים את רוחב התג — ובלי
         * המדידה, המיקום חושב לפי הרוחב הקודם והתג נדחף אל מחוץ
         * לשטח הנראה.
         *
         * זו הייתה "ההיעלמות": הוא לא נסגר ולא קרס, הוא פשוט הוצב
         * במקום שאי אפשר לראות.
         */
        UpdateLayout();

        // כל הצבה מחדש מחזירה לפינה, ולכן ההזזה הצידה מסתיימת כאן
        _asideTimer.Stop();
        StopGlide();

        var home = Home();

        Left = home.Left;
        Top = home.Top;
    }

    /// <summary>המקום של התג בפינה שנבחרה.</summary>
    private (double Left, double Top) Home()
    {
        var area = SystemParameters.WorkArea;

        var onRight = _settings.Corner is BadgeCorner.BottomRight or BadgeCorner.TopRight;
        var onBottom = _settings.Corner is BadgeCorner.BottomRight or BadgeCorner.BottomLeft;

        var left = onRight ? area.Right - ActualWidth - Margin : area.Left + Margin;
        var top = onBottom ? area.Bottom - ActualHeight - Margin : area.Top + Margin;

        /*
         * ורשת ביטחון: התג לעולם אינו יוצא מהשטח הנראה.
         *
         * מדידה שגויה, מסך שנותק, או שינוי רזולוציה — כל אחד מהם
         * יכול לייצר מיקום שלילי או מעבר לקצה. חלון מצב שאי אפשר
         * לראות אינו חלון מצב, וההידוק הזה זול מכל אבחון.
         */
        return (
            Clamp(left, area.Left, area.Right - ActualWidth),
            Clamp(top, area.Top, area.Bottom - ActualHeight));
    }

    /// <summary>
    /// מחליק את התג חזרה לפינה, במקום להקפיץ אותו.
    ///
    /// קפיצה נראית כמו תקלה: התג נעלם ממקום אחד ומופיע באחר. בהחלקה
    /// רואים לאן הוא הלך. היעד מחושב מחדש בכל פריים, כך שאם התג
    /// שינה רוחב באמצע הדרך הוא עדיין נוחת במקום.
    /// </summary>
    private void GlideHome()
    {
        _asideTimer.Stop();
        StopGlide();

        _glide = (DateTime.UtcNow, Left, Top);

        CompositionTarget.Rendering += OnGlideFrame;
    }

    private void OnGlideFrame(object? sender, EventArgs e)
    {
        if (_glide is not { } glide) return;

        var t = (DateTime.UtcNow - glide.Start).TotalMilliseconds / GlideTime.TotalMilliseconds;

        if (t >= 1)
        {
            Reposition();
            return;
        }

        // מאט לקראת הסוף, כמו חפץ שמונח במקומו
        var eased = 1 - Math.Pow(1 - t, 3);
        var home = Home();

        Left = glide.Left + (home.Left - glide.Left) * eased;
        Top = glide.Top + (home.Top - glide.Top) * eased;
    }

    private void StopGlide()
    {
        if (_glide is null) return;

        _glide = null;

        CompositionTarget.Rendering -= OnGlideFrame;
    }

    private static double Clamp(double value, double min, double max) =>
        max < min ? min : Math.Clamp(value, min, max);

    private void KeepInsideWorkArea()
    {
        var area = SystemParameters.WorkArea;

        Left = Clamp(Left, area.Left, area.Right - ActualWidth);
        Top = Clamp(Top, area.Top, area.Bottom - ActualHeight);
    }

    /// <summary>
    /// מה קורה כשמשחררים את התג אחרי גרירה.
    ///
    /// גרירה לרבע אחר של המסך מעבירה את התג לפינה של אותו רבע, והוא
    /// נשאר שם. גרירה שנשארת באותו רבע היא הזזה הצידה: התג מפריע
    /// ללחוץ על משהו שמתחתיו, ולכן הוא נשאר איפה ששוחרר לכמה שניות
    /// וחוזר לבד. קודם כל גרירה כזו קפצה מיד חזרה, ומי שרצה לפנות
    /// את המקום נאלץ להעביר את התג לפינה אחרת ולהחזיר אותו ביד.
    /// </summary>
    private void SettleAfterDrag()
    {
        var area = SystemParameters.WorkArea;
        var centerX = Left + ActualWidth / 2;
        var centerY = Top + ActualHeight / 2;

        var right = centerX > (area.Left + area.Right) / 2;
        var bottom = centerY > (area.Top + area.Bottom) / 2;

        var nearest = (right, bottom) switch
        {
            (true, true) => BadgeCorner.BottomRight,
            (false, true) => BadgeCorner.BottomLeft,
            (true, false) => BadgeCorner.TopRight,
            _ => BadgeCorner.TopLeft
        };

        if (nearest == _settings.Corner)
        {
            KeepInsideWorkArea();

            // גרירה נוספת בזמן ההמתנה מתחילה את הספירה מחדש
            _asideTimer.Stop();
            _asideTimer.Start();

            return;
        }

        _settings.Corner = nearest;
        _settings.Save();

        Reposition();
    }

    // ---------------------------------------------------------------- תצוגה

    private void OnStatusChanged(StatusSnapshot snapshot) =>
        Dispatcher.Invoke(() => Render(snapshot));

    private void Render(StatusSnapshot snapshot)
    {
        ShieldImage.Source = ToImageSource(snapshot.Status);
        StatusText.Text = TrayIconHost.StatusText(snapshot.Status);

        DetailText.Text = TrayText.BadgeDetail(snapshot);

        // גבול התג נצבע בצבע הסטטוס. זה מה שנקלט בעין הצידית,
        // עוד לפני שקוראים את הטקסט.
        var color = ShieldRenderer.StatusColor(snapshot.Status);

        Pill.BorderBrush = new SolidColorBrush(
            Color.FromArgb(0xB0, color.R, color.G, color.B));

        ToolTip = $"{TrayIconHost.StatusText(snapshot.Status)} — {snapshot.Headline}";
    }


    /// <summary>
    /// ממיר את המגן ל-ImageSource דרך PNG בזיכרון.
    ///
    /// הדרך הישירה, CreateBitmapSourceFromHBitmap, מחייבת שחרור ידני של
    /// ה-HBITMAP וזולגת בשקט אם שוכחים. כאן אין משאב לא מנוהל בכלל.
    /// </summary>
    private static ImageSource ToImageSource(SecurityStatus status)
    {
        using var bitmap = ShieldRenderer.RenderShield(64, ShieldRenderer.StatusColor(status), ShieldRenderer.MarkFor(status));
        using var stream = new MemoryStream();

        bitmap.Save(stream, System.Drawing.Imaging.ImageFormat.Png);
        stream.Position = 0;

        var image = new BitmapImage();

        image.BeginInit();
        image.CacheOption = BitmapCacheOption.OnLoad;
        image.StreamSource = stream;
        image.EndInit();
        image.Freeze();

        return image;
    }

    private void ApplyCollapsedState()
    {
        TextPanel.Visibility = _settings.Collapsed ? Visibility.Collapsed : Visibility.Visible;
        Pill.Padding = _settings.Collapsed
            ? new Thickness(5)
            : new Thickness(7, 4, 11, 4);

        CollapseItem.Header = _settings.Collapsed ? "הרחב" : "כווץ";
    }

    /// <summary>
    /// מרנדר מחדש, מכריח את החלון להיצמד שוב לגודל התוכן, ורושם את
    /// המצב שהתקבל. נקרא בעלייה ובכל בנייה מחדש (Revive).
    ///
    /// לתג יש שני גדלים בלבד: מכווץ (מגן) ומורחב (מגן וטקסט). דווח
    /// מהשטח גודל ביניים בלי טקסט — מצב שאינו אמור להתקיים. החשד
    /// הוא ש-SizeToContent אינו מחשב מחדש אחרי החלפת נראות או בניית
    /// המשטח מחדש, ומשאיר גודל תקוע שאינו תואם את התוכן. איפוס
    /// ל-Manual וחזרה מכריח התאמה נקייה. הרישום שמלווה יאמת אם זה
    /// באמת מה שקרה, במקום לנחש.
    /// </summary>
    public void Relayout(string why)
    {
        if (_previewOnly) return;

        ApplyCollapsedState();
        Render(_poller.Current);

        SizeToContent = SizeToContent.Manual;
        SizeToContent = SizeToContent.WidthAndHeight;
        UpdateLayout();

        LogState(why);
    }

    /// <summary>
    /// בודק שגודל החלון תואם את התוכן, ומתקן אם לא.
    ///
    /// נראה בשטח אחרי שינה: התג חשב שהוא מכווץ (בתפריט הופיע "הרחב"),
    /// אבל החלון נשאר ברוחב המורחב — גלולה רחבה עם מגן בלבד. שני
    /// מנגנונים נמדדו ונשללו: שינוי גודל מבחוץ (WPF מחזיר את הגודל
    /// מיד) וכיווץ דרך בקשת סגירה (מתכווץ כראוי). הגורם עצמו קורה רק
    /// סביב שינה ולא שוחזר, ולכן במקום לנחש אותו — משווים את מה שרואים
    /// למה שאמור להיות, מתקנים, ורושמים את המספרים ליומן.
    ///
    /// DesiredSize של התוכן הוא גודל התוכן גם כשהחלון תקוע: הגלולה
    /// נמתחת לרוחב החלון בסידור, אבל מבקשת רק את מה שהתוכן צריך.
    /// </summary>
    public void HealSize()
    {
        if (_previewOnly || Content is not FrameworkElement root) return;

        UpdateLayout();

        var wanted = root.DesiredSize;

        if (wanted.Width <= 0 || wanted.Height <= 0) return;

        if (Math.Abs(ActualWidth - wanted.Width) <= 2 && Math.Abs(ActualHeight - wanted.Height) <= 2)
            return;

        TrayDiagnostics.Warn(
            "badge-size-mismatch",
            $"גודל התג אינו תואם את התוכן: חלון {ActualWidth:F0}x{ActualHeight:F0}, " +
            $"תוכן {wanted.Width:F0}x{wanted.Height:F0}, מכווץ={_settings.Collapsed}, " +
            $"SizeToContent={SizeToContent}. מתאים מחדש.");

        Relayout("אי-התאמת גודל");
        Reposition();
    }

    /// <summary>רושם את מידות התג ומצבו, למדידה ולא לניחוש.</summary>
    private void LogState(string why)
    {
        TrayDiagnostics.Warn(
            "badge-state:" + why,
            $"מצב התג ({why}): {ActualWidth:F0}x{ActualHeight:F0}, " +
            $"מכווץ={_settings.Collapsed}, פאנל-טקסט={TextPanel.Visibility}, " +
            $"סטטוס=\"{StatusText.Text}\", פרט=\"{DetailText.Text}\"");
    }

    // ---------------------------------------------------------------- אינטראקציה

    protected override void OnMouseLeftButtonDown(MouseButtonEventArgs e)
    {
        base.OnMouseLeftButtonDown(e);

        // מי שתופס את התג באמצע הדרך חזרה מקבל אותו ליד
        var wasGliding = _glide is not null;

        StopGlide();

        var startLeft = Left;
        var startTop = Top;

        try
        {
            // DragMove חוסם עד שחרור הכפתור, ולכן ההשוואה שאחריו
            // מבדילה בין גרירה ללחיצה
            DragMove();
        }
        catch (InvalidOperationException)
        {
            // קורה כשהכפתור שוחרר לפני שהגרירה התחילה
        }

        var moved = Math.Abs(Left - startLeft) + Math.Abs(Top - startTop);

        if (moved < DragThreshold)
        {
            // לחיצה בלי גרירה באמצע הדרך: התג ממשיך הביתה, ולא נתקע שם
            if (wasGliding) GlideHome();

            ShowDetails();
            return;
        }

        SettleAfterDrag();
    }

    private void OnShowDetails(object sender, RoutedEventArgs e) => ShowDetails();

    private void ShowDetails() => BadgeActions.ShowStatusWindow?.Invoke();

    // הבדיקה רצה בחלון המצב, כי שם יש מקום ליומן שלה
    private void OnRunCheck(object sender, RoutedEventArgs e) => BadgeActions.RunCheck?.Invoke();

    private void OnToggleCollapse(object sender, RoutedEventArgs e)
    {
        _settings.Collapsed = !_settings.Collapsed;
        _settings.Save();

        ApplyCollapsedState();

        /*
         * הטקסט מצויר מחדש בהרחבה.
         *
         * במצב מכווץ הוא מוסתר, ולכן עדכוני מצב שהגיעו בזמן הזה
         * כתבו לתוך רכיב שאיש לא רואה. בלי הציור הזה, ההרחבה הייתה
         * מגלה את מה שהיה נכון בפעם האחרונה שהתג היה פתוח.
         */
        Render(_poller.Current);

        // Loaded ולא Normal: המדידה מחדש חייבת להסתיים לפני שמחשבים
        // מיקום שמסתמך עליה
        Dispatcher.BeginInvoke(DispatcherPriority.Loaded, Reposition);
    }

    private void OnFlipSide(object sender, RoutedEventArgs e)
    {
        _settings.Corner = _settings.Corner switch
        {
            BadgeCorner.BottomRight => BadgeCorner.BottomLeft,
            BadgeCorner.BottomLeft => BadgeCorner.BottomRight,
            BadgeCorner.TopRight => BadgeCorner.TopLeft,
            _ => BadgeCorner.TopRight
        };

        _settings.Save();
        Reposition();
    }

    // ---------------------------------------------------------------- סגירה

    /// <summary>מאפשר סגירה אמיתית רק כשהאפליקציה כולה נסגרת.</summary>
    public void ShutdownAndClose()
    {
        _shuttingDown = true;
        Close();
    }

    protected override void OnClosing(System.ComponentModel.CancelEventArgs e)
    {
        // Alt+F4 על התג לא אמור להעלים את מחוון ההגנה. במקום זאת
        // הוא מכווץ אותו למגן בלבד — פשרה בין נראות לבין שליטת המשתמש.
        if (!_shuttingDown)
        {
            e.Cancel = true;

            if (!_settings.Collapsed)
            {
                // הדרך היחידה לכיווץ שאינה לחיצה של המשתמש — נרשמת
                TrayDiagnostics.Warn("badge-close-collapse", "התג קיבל בקשת סגירה וכווץ במקום להיסגר.");

                _settings.Collapsed = true;
                _settings.Save();

                ApplyCollapsedState();
                Dispatcher.BeginInvoke(Reposition);
            }

            return;
        }

        _asideTimer.Stop();
        StopGlide();

        _poller.StatusChanged -= OnStatusChanged;
        SystemEvents.DisplaySettingsChanged -= OnDisplayChanged;

        base.OnClosing(e);
    }

    /// <summary>
    /// מונע מהתג להופיע ברשימת Alt+Tab. חלון כלי אינו נכלל בה,
    /// ואין סיבה שמחוון סטטוס יופיע כחלון לכל דבר.
    /// </summary>
    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        var handle = new WindowInteropHelper(this).Handle;
        var style = NativeMethods.GetWindowLong(handle, NativeMethods.GWL_EXSTYLE);

        NativeMethods.SetWindowLong(
            handle,
            NativeMethods.GWL_EXSTYLE,
            style | NativeMethods.WS_EX_TOOLWINDOW | NativeMethods.WS_EX_NOACTIVATE);
    }
}

/// <summary>גשר בין התג לבין שאר האפליקציה, בלי תלות הדדית בין המחלקות.</summary>
public static class BadgeActions
{
    public static Action? ShowStatusWindow { get; set; }

    /// <summary>פותח את חלון המצב ומריץ בו את הבדיקה המלאה.</summary>
    public static Action? RunCheck { get; set; }
}

internal static partial class NativeMethods
{
    public const int GWL_EXSTYLE = -20;
    public const int WS_EX_TOOLWINDOW = 0x00000080;
    public const int WS_EX_NOACTIVATE = 0x08000000;

    [System.Runtime.InteropServices.LibraryImport("user32.dll", EntryPoint = "GetWindowLongW")]
    public static partial int GetWindowLong(IntPtr hWnd, int nIndex);

    [System.Runtime.InteropServices.LibraryImport("user32.dll", EntryPoint = "SetWindowLongW")]
    public static partial int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
