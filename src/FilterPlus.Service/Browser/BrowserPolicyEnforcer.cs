using System.Runtime.Versioning;
using System.Text.Json;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Microsoft.Win32;
using FilterPlus.Core.Models;
using FilterPlus.Service.Net;
using FilterPlus.Service.State;
using FilterPlus.Service.Workers;

namespace FilterPlus.Service.Browser;

/// <summary>
/// מתקין ומסיר את תוסף הדפדפן דרך Enterprise Policy ברישום.
///
/// Chrome ו-Edge תומכים בהתקנה כפויה דרך מפתח הרישום
/// ExtensionInstallForcelist. הערך הוא מזהה התוסף וכתובת
/// קובץ העדכון, והדפדפן מתקין אותו בלי שהמשתמש יכול להסיר.
///
/// הסוכן רץ כ-SYSTEM ולכן כותב ל-HKLM. השינוי נכנס לתוקף
/// בעלייה הבאה של הדפדפן, או תוך דקות ספורות בדפדפן שכבר רץ.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class BrowserPolicyEnforcer
{
    /// <summary>
    /// הדפדפנים שהתוסף מותקן בהם, לפי שורש המדיניות של כל אחד ברישום.
    ///
    /// Brave בנוי על Chromium: הוא קורא מדיניות באותו מבנה, משורש
    /// משלו, ומתקין תוספים מחנות Chrome. Edge מתקין בכפייה מהחנות
    /// של Chrome רק במחשב בדומיין; במחשב רגיל הוא מתעלם מההוראה,
    /// ועד שהתוסף יפורסם גם בחנות של Edge הוא אינו מותקן שם.
    /// </summary>
    private static readonly (string Name, string Root)[] Browsers =
    [
        ("Chrome", @"SOFTWARE\Policies\Google\Chrome"),
        ("Edge", @"SOFTWARE\Policies\Microsoft\Edge"),
        ("Brave", @"SOFTWARE\Policies\BraveSoftware\Brave"),
    ];

    private static string ForcelistPath(string root) => root + @"\ExtensionInstallForcelist";

    private static string ManagedPath(string root, string extensionId) =>
        $@"{root}\3rdparty\extensions\{extensionId}\policy";

    /// <summary>
    /// מזהה התוסף.
    ///
    /// נגזר מהמפתח הציבורי שב-manifest כשהתוסף נארז כ-CRX. ערך
    /// ברירת מחדל לפיתוח; בהפצה הוא נקבע מהמפתח שנוצר בבנייה.
    /// </summary>
    private readonly string _extensionId;

    /// <summary>המזהה שההוראה ברישום מתקינה, ושתיקייתו צריכה להופיע בפרופיל.</summary>
    public string ExtensionId => _extensionId;

    private readonly string _updateUrl;
    private readonly ILogger<BrowserPolicyEnforcer> _log;
    private readonly EventQueue _events;

    private (bool AudioOnly, bool HideThumbnails, IReadOnlyList<string>? Channels, bool AiSafeMode, IReadOnlyList<string>? AiBlockedKeywords) _last = (true, true, null, false, null);

    /*
     * חלון פרטי ומצב אורח.
     *
     * התוסף אינו פעיל בהם: Chrome אינו מריץ תוספים בחלון גלישה בסתר
     * בלי אישור של המשתמש, ובמצב אורח אין תוספים כלל. כל עוד הם
     * פתוחים, סינון יוטיוב וסינון ה-AI נעקפים בקיצור מקשים אחד.
     *
     * לכן, כשאחד מהסינונים האלה פעיל, הסוכן כותב לכל דפדפן את
     * המדיניות שמכבה אותם. הערכים הם של מדיניות Chromium הרשמית:
     *   IncognitoModeAvailability = 1   גלישה בסתר אינה זמינה
     *   InPrivateModeAvailability = 1   אותו דבר, בשם של Edge
     *   BrowserGuestModeEnabled   = 0   אין מצב אורח
     *   TorDisabled               = 1   חלון Tor של Brave, שגם בו אין תוסף
     *
     * מה שנכתב כאן נרשם במפתח של הסוכן, ורק הוא נמחק כשהסינון כבה.
     * ערך שמנהל הרשת קבע בעצמו נשאר במקומו.
     */
    private static readonly (string Browser, string Value, int Locked)[] PrivateModes =
    [
        ("Chrome", "IncognitoModeAvailability", 1),
        ("Chrome", "BrowserGuestModeEnabled", 0),
        ("Edge", "InPrivateModeAvailability", 1),
        ("Edge", "BrowserGuestModeEnabled", 0),
        ("Brave", "IncognitoModeAvailability", 1),
        ("Brave", "BrowserGuestModeEnabled", 0),
        ("Brave", "TorDisabled", 1),
    ];

    private const string AgentKey = @"SOFTWARE\FilterPlus\Agent";
    private const string PrivateModesMarker = "BrowserPrivateModesLocked";

    /*
     * DNS מוצפן של הדפדפן, כשיש רשימה שחורה.
     *
     * הרשימה השחורה נאכפת בשרת השמות המקומי. דפדפן ש"DNS מאובטח"
     * דלוק בו שואל שרת חיצוני ישירות ב-HTTPS, ואינו עובר שם בכלל.
     * המדיניות הזו מכבה את ההגדרה ונועלת אותה. כמו בחלון הפרטי, רק
     * מה שהסוכן כתב נמחק כשהרשימה מתרוקנת.
     */
    private const string SecureDnsValue = "DnsOverHttpsMode";
    private const string SecureDnsOff = "off";
    private const string SecureDnsMarker = "BrowserSecureDnsOff";

    private bool? _secureDnsOff;

    /// <summary>מכבה או מחזיר את ה-DNS המוצפן בדפדפנים.</summary>
    public void EnforceSecureDnsOff(bool off)
    {
        try
        {
            if (off)
            {
                var wrote = false;

                foreach (var (_, root) in Browsers)
                {
                    using var key = Registry.LocalMachine.CreateSubKey(root);

                    if (key.GetValue(SecureDnsValue) as string == SecureDnsOff) continue;

                    key.SetValue(SecureDnsValue, SecureDnsOff, RegistryValueKind.String);
                    wrote = true;
                }

                if (wrote || _secureDnsOff != true)
                {
                    using var agent = Registry.LocalMachine.CreateSubKey(AgentKey);
                    agent.SetValue(SecureDnsMarker, 1, RegistryValueKind.DWord);
                }

                if (wrote) _log.LogInformation("ה-DNS המוצפן בדפדפנים כובה, בגלל הרשימה השחורה.");

                _secureDnsOff = true;
                return;
            }

            if (_secureDnsOff == false) return;

            _secureDnsOff = false;

            using var marker = Registry.LocalMachine.OpenSubKey(AgentKey, writable: true);

            if (marker?.GetValue(SecureDnsMarker) is not int written || written != 1) return;

            foreach (var (_, root) in Browsers)
            {
                using var key = Registry.LocalMachine.OpenSubKey(root, writable: true);

                if (key?.GetValue(SecureDnsValue) as string == SecureDnsOff)
                    key.DeleteValue(SecureDnsValue, throwOnMissingValue: false);
            }

            marker.DeleteValue(SecureDnsMarker, throwOnMissingValue: false);

            _log.LogInformation("ה-DNS המוצפן בדפדפנים הוחזר.");
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            _log.LogError(ex, "אין הרשאה לכתוב את מדיניות ה-DNS המוצפן בדפדפנים.");
        }
    }

    private bool _lockPrivate;

    public BrowserPolicyEnforcer(
        ILogger<BrowserPolicyEnforcer> log,
        IOptions<ServerOptions> server,
        EventQueue events)
    {
        _log = log;
        _events = events;

        _extensionId = server.Value.BrowserExtensionId ?? StoreExtensionId;

        // מזהה שהוגדר במפורש כמזהה הישן ממשיך להתעדכן מהשרת שלנו:
        // זה המסלול של מחשבים בדומיין ושל סביבת פיתוח.
        _updateUrl = _extensionId == SelfHostedExtensionId
            ? $"{server.Value.BaseUrl.TrimEnd('/')}/extension/update.xml"
            : StoreUpdateUrl;
    }

    /*
     * התוסף מותקן מחנות Chrome, ולא מהשרת שלנו.
     *
     * Chrome ו-Edge ב-Windows מתקינים בכפייה תוסף שאינו מהחנות רק
     * במחשב שמצורף לדומיין. במחשב רגיל הם מתעלמים מההוראה בשקט:
     * הרישום נכתב, והתוסף לא הופיע. נמדד בשטח, אחרי שסינון יוטיוב,
     * סינון ה-AI ודף החסימה נבנו כולם על תוסף שלא היה מותקן.
     *
     * המזהה בחנות שונה מזה של האריזה העצמית, כי החנות חותמת במפתח
     * משלה.
     */
    private const string StoreExtensionId = "fpemgidgnkghmdccmnlfjcoonjdnpnog";
    private const string StoreUpdateUrl = "https://clients2.google.com/service/update2/crx";

    /// <summary>המזהה של האריזה העצמית, שהופצה מהשרת עד 1.1.70.</summary>
    private const string SelfHostedExtensionId = "omoghjemibdpdpfdnbfajkejbfhhcogp";

    /// <summary>
    /// המזהים שמקבלים את ההגדרות. המזהה הישן נשאר כדי שעותק שנטען
    /// ביד לבדיקה (artifacts/extension-test) יקבל אותן גם הוא.
    /// </summary>
    private IEnumerable<string> PolicyIds =>
        new[] { _extensionId, SelfHostedExtensionId }.Distinct(StringComparer.Ordinal);

    private bool _blockPageActive;
    private bool _blockPageWanted;
    private string _blockPageDomains = "[]";

    /// <summary>האם Enforce כבר רץ פעם אחת מאז עליית השירות.</summary>
    public bool Configured { get; private set; }

    /// <summary>האם הרשימה הלבנה דורשת את התוסף, בשביל דף החסימה.</summary>
    public bool BlockPageWanted => _blockPageWanted;

    /// <summary>
    /// מה התוסף צריך לדעת על הרשימה הלבנה. נכתב ב-Enforce הבא.
    ///
    /// התוסף אינו חוסם דבר: החסימה היא של שרת השמות ושל WFP. הוא
    /// מקבל את הרשימה רק כדי לדעת מתי ניווט שנכשל הוא "אינו ברשימה"
    /// ולא תקלת רשת, ואז להציג דף חסימה במקום שגיאת הדפדפן.
    /// </summary>
    public void SetBlockPage(bool active, IReadOnlyList<string> domains)
    {
        _blockPageActive = active;
        _blockPageWanted = active || domains.Count > 0;
        _blockPageDomains = JsonSerializer.Serialize(domains);
    }

    private string ForcelistEntry => $"{_extensionId};{_updateUrl}";

    /// <summary>
    /// מיישם את המצב הרצוי: מתקין או מסיר את התוסף בשני הדפדפנים,
    /// וכותב את הגדרות managed storage לרישום.
    /// </summary>
    public void Enforce(
        bool install,
        bool audioOnly = true,
        bool hideThumbnails = true,
        IReadOnlyList<string>? allowedChannels = null,
        bool aiSafeMode = false,
        IReadOnlyList<string>? aiBlockedKeywords = null)
    {
        var channels = JsonSerializer.Serialize(allowedChannels ?? Array.Empty<string>());
        var keywords = JsonSerializer.Serialize(aiBlockedKeywords ?? Array.Empty<string>());
        _last = (audioOnly, hideThumbnails, allowedChannels, aiSafeMode, aiBlockedKeywords);
        Configured = true;

        // דף החסימה של הרשימה הלבנה לבדו אינו סיבה: שם החסימה היא של
        // שרת השמות, והיא חלה גם בחלון פרטי.
        _lockPrivate = install && (audioOnly || hideThumbnails || aiSafeMode);
        EnforcePrivateModes(_lockPrivate);

        foreach (var (name, root) in Browsers)
        {
            EnforceForBrowser(ForcelistPath(root), name, install);

            foreach (var id in PolicyIds)
            {
                if (install)
                    WriteManagedStorage(ManagedPath(root, id), name, audioOnly, hideThumbnails, channels, aiSafeMode, keywords);
                else
                    RemoveManagedStorage(ManagedPath(root, id), name);
            }
        }
    }

    /// <summary>
    /// בודק שהמצב ברישום תואם למצב הרצוי. מחזיר true כשתקין.
    /// </summary>
    public bool Verify(bool shouldBeInstalled)
    {
        return Browsers.All(b => VerifyBrowser(ForcelistPath(b.Root), shouldBeInstalled))
            && (!_lockPrivate || PrivateModesLocked());
    }

    /// <summary>
    /// בודק ומתקן. מחזיר true אם נדרש תיקון.
    /// </summary>
    public bool VerifyAndRestore(bool shouldBeInstalled)
    {
        if (Verify(shouldBeInstalled)) return false;

        _log.LogWarning("מדיניות תוסף הדפדפן שונתה מחוץ לסוכן. מוחזרת.");

        _events.Enqueue(new TamperEvent
        {
            Kind = TamperKind.BrowserPolicyTampered,
            Detail = "מפתחות הרישום של תוסף הדפדפן שונו. הוחזרו."
        });

        // ההגדרות האחרונות שהוחלו, ולא ברירות המחדל: שחזור לא אמור
        // להחזיר גם הגדרות שההורה כיבה, או למחוק את הערוצים המותרים.
        Enforce(shouldBeInstalled, _last.AudioOnly, _last.HideThumbnails, _last.Channels, _last.AiSafeMode, _last.AiBlockedKeywords);
        return true;
    }

    private void EnforceForBrowser(string policyPath, string browserName, bool install)
    {
        try
        {
            // הוראת ההתקנה של האריזה העצמית, שנכתבה עד 1.1.70.
            if (_extensionId != SelfHostedExtensionId)
                RemoveEntry(policyPath, browserName, SelfHostedExtensionId);

            if (install)
                EnsureEntry(policyPath, browserName);
            else
                RemoveEntry(policyPath, browserName, _extensionId);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            _log.LogError(ex, "אין הרשאה לכתוב מדיניות {Browser}.", browserName);
        }
    }

    private void EnsureEntry(string policyPath, string browserName)
    {
        using var key = Registry.LocalMachine.CreateSubKey(policyPath);

        foreach (var name in key.GetValueNames())
        {
            if (key.GetValue(name) is string val &&
                val.StartsWith(_extensionId, StringComparison.OrdinalIgnoreCase))
            {
                if (string.Equals(val, ForcelistEntry, StringComparison.Ordinal))
                    return;

                key.SetValue(name, ForcelistEntry, RegistryValueKind.String);

                _log.LogInformation(
                    "כתובת העדכון של תוסף {Browser} עודכנה.", browserName);
                return;
            }
        }

        var next = NextIndex(key);
        key.SetValue(next.ToString(), ForcelistEntry, RegistryValueKind.String);

        _log.LogInformation("תוסף שמע הותקן ב-{Browser} (אינדקס {Index}).",
            browserName, next);
    }

    private void RemoveEntry(string policyPath, string browserName, string extensionId)
    {
        using var key = Registry.LocalMachine.OpenSubKey(policyPath, writable: true);
        if (key is null) return;

        foreach (var name in key.GetValueNames())
        {
            if (key.GetValue(name) is string val &&
                val.StartsWith(extensionId, StringComparison.OrdinalIgnoreCase))
            {
                key.DeleteValue(name);

                _log.LogInformation("תוסף שמע הוסר מ-{Browser}.", browserName);
            }
        }
    }

    private bool VerifyBrowser(string policyPath, bool shouldExist)
    {
        try
        {
            using var key = Registry.LocalMachine.OpenSubKey(policyPath);

            if (key is null)
                return !shouldExist;

            var found = key.GetValueNames().Any(name =>
                key.GetValue(name) is string val &&
                val.StartsWith(_extensionId, StringComparison.OrdinalIgnoreCase));

            return found == shouldExist;
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            return true;
        }
    }

    private void WriteManagedStorage(string path, string browserName, bool audioOnly, bool hideThumbnails, string channelsJson, bool aiSafeMode, string keywordsJson)
    {
        try
        {
            using var key = Registry.LocalMachine.CreateSubKey(path);
            key.SetValue("audioOnly", audioOnly ? 1 : 0, RegistryValueKind.DWord);
            key.SetValue("hideThumbnails", hideThumbnails ? 1 : 0, RegistryValueKind.DWord);
            key.SetValue("aiSafeMode", aiSafeMode ? 1 : 0, RegistryValueKind.DWord);

            // מחרוזת JSON ולא רשימה: סוג string עובר ל-managed storage
            // בדיוק כמו הבוליאנים, בלי תלות בייצוג רשימות ברישום.
            key.SetValue("allowedChannels", channelsJson, RegistryValueKind.String);
            key.SetValue("aiBlockedKeywords", keywordsJson, RegistryValueKind.String);

            key.SetValue("whitelistActive", _blockPageActive ? 1 : 0, RegistryValueKind.DWord);
            key.SetValue("whitelistDomains", _blockPageDomains, RegistryValueKind.String);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            _log.LogError(ex, "אין הרשאה לכתוב managed storage ל-{Browser}.", browserName);
        }
    }

    private void RemoveManagedStorage(string path, string browserName)
    {
        try
        {
            Registry.LocalMachine.DeleteSubKeyTree(path, throwOnMissingSubKey: false);
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            _log.LogError(ex, "אין הרשאה למחוק managed storage של {Browser}.", browserName);
        }
    }

    private static string RootOf(string browser) =>
        Browsers.First(b => b.Name == browser).Root;

    /// <summary>
    /// מכבה או מחזיר את החלון הפרטי ואת מצב האורח בכל הדפדפנים.
    /// </summary>
    private void EnforcePrivateModes(bool locked)
    {
        try
        {
            if (locked)
            {
                foreach (var (browser, value, lockedValue) in PrivateModes)
                {
                    using var key = Registry.LocalMachine.CreateSubKey(RootOf(browser));

                    if (key.GetValue(value) is int current && current == lockedValue) continue;

                    key.SetValue(value, lockedValue, RegistryValueKind.DWord);
                }

                using (var agent = Registry.LocalMachine.CreateSubKey(AgentKey))
                    agent.SetValue(PrivateModesMarker, 1, RegistryValueKind.DWord);

                return;
            }

            // רק מה שהסוכן עצמו כתב. בלי הסימון אין לדעת, ונשארים מחמירים.
            using var marker = Registry.LocalMachine.OpenSubKey(AgentKey, writable: true);

            if (marker?.GetValue(PrivateModesMarker) is not int written || written != 1) return;

            foreach (var (browser, value, lockedValue) in PrivateModes)
            {
                using var key = Registry.LocalMachine.OpenSubKey(RootOf(browser), writable: true);

                if (key?.GetValue(value) is int current && current == lockedValue)
                    key.DeleteValue(value, throwOnMissingValue: false);
            }

            marker.DeleteValue(PrivateModesMarker, throwOnMissingValue: false);

            _log.LogInformation("החלון הפרטי ומצב האורח בדפדפנים הוחזרו.");
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            _log.LogError(ex, "אין הרשאה לכתוב את מדיניות החלון הפרטי בדפדפנים.");
        }
    }

    private static bool PrivateModesLocked()
    {
        try
        {
            foreach (var (browser, value, lockedValue) in PrivateModes)
            {
                using var key = Registry.LocalMachine.OpenSubKey(RootOf(browser));

                if (key?.GetValue(value) is not int current || current != lockedValue) return false;
            }

            return true;
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException)
        {
            return true;
        }
    }

    private static int NextIndex(RegistryKey key)
    {
        var max = 0;

        foreach (var name in key.GetValueNames())
        {
            if (int.TryParse(name, out var idx) && idx > max)
                max = idx;
        }

        return max + 1;
    }
}
