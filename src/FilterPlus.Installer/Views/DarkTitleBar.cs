using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Interop;

namespace FilterPlus.Installer.Views;

/// <summary>
/// פס הכותרת של Windows בצבע כהה, כמו החלון.
///
/// בלי זה פס לבן יושב מעל חלון כהה, ונראה כמו שני חלונות מודבקים.
/// במערכת שאינה תומכת הקריאה נכשלת בשקט והפס נשאר כמו שהוא.
/// </summary>
internal static class DarkTitleBar
{
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr hwnd, int attribute, ref int value, int size);

    /// <summary>לקרוא מתוך OnSourceInitialized, כשלחלון כבר יש ידית.</summary>
    public static void Apply(Window window)
    {
        try
        {
            var dark = 1;

            // 20: DWMWA_USE_IMMERSIVE_DARK_MODE
            _ = DwmSetWindowAttribute(new WindowInteropHelper(window).Handle, 20, ref dark, sizeof(int));
        }
        catch (Exception)
        {
            // קישוט בלבד
        }
    }
}
