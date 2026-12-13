using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace FilterPlus.Installer;

/// <summary>
/// בודק שקובץ חתום בחתימה תקפה של Microsoft.
///
/// סביבת ההרצה מורדת ומורצת בהרשאות מלאות, ובעדכון ברקע היא רצה
/// כ-SYSTEM. מאז שההורדה יכולה להגיע גם דרך השרת שלנו ולא רק ישירות
/// מ-Microsoft, כתובת המקור כבר אינה ערובה לתוכן. החתימה כן: קובץ
/// שאינו חתום בידי Microsoft אינו מורץ, מאיזה מקור שלא הגיע.
///
/// שתי בדיקות, ושתיהן נחוצות. WinVerifyTrust מאשר שהחתימה שלמה
/// ושהשרשרת מגיעה לשורש מהימן, אבל הוא מאשר כל חותם מהימן. שם
/// החותם הוא שמצמצם את זה ל-Microsoft.
/// </summary>
public static class MicrosoftSignature
{
    private const string Publisher = "O=Microsoft Corporation";

    public static bool IsValid(string path)
    {
        try
        {
            return File.Exists(path) && TrustVerified(path) && SignedByMicrosoft(path);
        }
        catch (Exception ex) when (ex is CryptographicException or IOException
            or UnauthorizedAccessException or DllNotFoundException or EntryPointNotFoundException)
        {
            return false;
        }
    }

    private static bool SignedByMicrosoft(string path)
    {
#pragma warning disable SYSLIB0057 // אין חלופה שקוראת את החותם מקובץ חתום
        using var signer = X509Certificate.CreateFromSignedFile(path);
#pragma warning restore SYSLIB0057

        return signer.Subject.Contains(Publisher, StringComparison.OrdinalIgnoreCase);
    }

    private static bool TrustVerified(string path)
    {
        var fileInfo = new WINTRUST_FILE_INFO
        {
            cbStruct = (uint)Marshal.SizeOf<WINTRUST_FILE_INFO>(),
            pcwszFilePath = path
        };

        var filePtr = Marshal.AllocHGlobal(Marshal.SizeOf<WINTRUST_FILE_INFO>());
        var dataPtr = Marshal.AllocHGlobal(Marshal.SizeOf<WINTRUST_DATA>());

        try
        {
            Marshal.StructureToPtr(fileInfo, filePtr, false);

            var data = new WINTRUST_DATA
            {
                cbStruct = (uint)Marshal.SizeOf<WINTRUST_DATA>(),
                dwUIChoice = WTD_UI_NONE,

                /*
                 * בלי בדיקת ביטול ברשת.
                 *
                 * הבדיקה רצה בדיוק במחשבים שהרשת שלהם חסומה, ובדיקת
                 * ביטול שאינה מגיעה לשרת של Microsoft הייתה מכשילה
                 * קובץ תקין. שלמות החתימה והשרשרת נבדקות מקומית.
                 */
                fdwRevocationChecks = WTD_REVOKE_NONE,
                dwUnionChoice = WTD_CHOICE_FILE,
                pFile = filePtr,
                dwStateAction = WTD_STATEACTION_IGNORE,
                dwProvFlags = WTD_CACHE_ONLY_URL_RETRIEVAL
            };

            Marshal.StructureToPtr(data, dataPtr, false);

            return WinVerifyTrust(IntPtr.Zero, GenericVerifyV2, dataPtr) == 0;
        }
        finally
        {
            Marshal.DestroyStructure<WINTRUST_FILE_INFO>(filePtr);
            Marshal.FreeHGlobal(filePtr);
            Marshal.FreeHGlobal(dataPtr);
        }
    }

    private const uint WTD_UI_NONE = 2;
    private const uint WTD_REVOKE_NONE = 0;
    private const uint WTD_CHOICE_FILE = 1;
    private const uint WTD_STATEACTION_IGNORE = 0;
    private const uint WTD_CACHE_ONLY_URL_RETRIEVAL = 0x1000;

    private static readonly Guid GenericVerifyV2 = new("00AAC56B-CD44-11d0-8CC2-00C04FC295EE");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct WINTRUST_FILE_INFO
    {
        public uint cbStruct;
        [MarshalAs(UnmanagedType.LPWStr)] public string pcwszFilePath;
        public IntPtr hFile;
        public IntPtr pgKnownSubject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WINTRUST_DATA
    {
        public uint cbStruct;
        public IntPtr pPolicyCallbackData;
        public IntPtr pSIPClientData;
        public uint dwUIChoice;
        public uint fdwRevocationChecks;
        public uint dwUnionChoice;
        public IntPtr pFile;
        public uint dwStateAction;
        public IntPtr hWVTStateData;
        public IntPtr pwszURLReference;
        public uint dwProvFlags;
        public uint dwUIContext;
        public IntPtr pSignatureSettings;
    }

    [DllImport("wintrust.dll", ExactSpelling = true, PreserveSig = true)]
    private static extern int WinVerifyTrust(
        IntPtr hwnd, [MarshalAs(UnmanagedType.LPStruct)] Guid pgActionID, IntPtr pWVTData);
}
