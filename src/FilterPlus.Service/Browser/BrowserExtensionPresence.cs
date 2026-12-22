using System.Diagnostics;
using System.Runtime.Versioning;
using Microsoft.Extensions.Logging;
using Microsoft.Win32;
using FilterPlus.Core.Models;
using FilterPlus.Core.Policy;
using FilterPlus.Service.State;
using FilterPlus.Service.Workers;

namespace FilterPlus.Service.Browser;

/// <summary>
/// בודק שהתוסף מותקן בפועל בדפדפנים שרצים, ולא רק שההוראה ברישום.
///
/// <see cref="BrowserPolicyEnforcer"/> כותב את הוראת ההתקנה ושומר
/// עליה. מה שהדפדפן עשה איתה נבדק כאן: בכל פרופיל שהדפדפן הרץ טען,
/// צריכה להיות תיקיית התוסף. מתי חוסמים ומתי משחררים מחליט
/// <see cref="ExtensionPresenceTracker"/>.
///
/// Edge אינו נבדק. במחשב שאינו בדומיין הוא אינו מתקין את התוסף מחנות
/// Chrome כלל, ובדיקה שלו הייתה חוסמת אותו בכל מחשב כזה.
/// </summary>
[SupportedOSPlatform("windows")]
public sealed class BrowserExtensionPresence
{
    private static readonly (string Name, string Process, string UserData)[] Watched =
    [
        ("Chrome", "chrome", @"Google\Chrome\User Data"),
        ("Brave", "brave", @"BraveSoftware\Brave-Browser\User Data"),
    ];

    /// <summary>תיקיות בנתוני המשתמש שאינן פרופיל של גלישה, ותוספים אינם מותקנים בהן.</summary>
    private static readonly string[] NotBrowsingProfiles = ["System Profile", "Guest Profile"];

    private const string ProfileListKey = @"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList";

    private readonly ILogger<BrowserExtensionPresence> _log;
    private readonly BrowserPolicyEnforcer _browser;
    private readonly EventQueue _events;
    private readonly ExtensionPresenceTracker _tracker = new();
    private readonly object _lock = new();

    private volatile IReadOnlyList<string> _blocked = [];

    public BrowserExtensionPresence(
        ILogger<BrowserExtensionPresence> log,
        BrowserPolicyEnforcer browser,
        EventQueue events)
    {
        _log = log;
        _browser = browser;
        _events = events;
    }

    /// <summary>קובצי ההרצה של הדפדפנים שחסומים כרגע כי התוסף חסר בהם.</summary>
    public IReadOnlyList<string> Blocked => _blocked;

    /// <summary>
    /// בדיקה אחת. מחזיר true כשרשימת החסומים השתנתה, ואז צריך לבנות
    /// את האכיפה מחדש.
    /// </summary>
    public bool Check(bool filterWanted)
    {
        ExtensionPresenceResult result;
        var observations = new List<(string Name, BrowserObservation Seen)>();

        lock (_lock)
        {
            if (!filterWanted)
            {
                result = _tracker.Clear();
            }
            else
            {
                var roots = LocalAppDataRoots();

                foreach (var (name, process, userData) in Watched)
                    observations.Add((name, Observe(process, userData, roots)));

                result = _tracker.Observe(observations.Select(o => o.Seen), DateTimeOffset.UtcNow);
            }

            _blocked = result.Blocked;
        }

        foreach (var seen in result.NewlyBlocked)
        {
            var name = observations.First(o => o.Seen == seen).Name;
            var profiles = string.Join(", ", seen.ProfilesMissingExtension);

            _log.LogWarning(
                "התוסף של Filter+ אינו מותקן ב-{Browser} (פרופיל: {Profiles}). הדפדפן נחסם עד שיופעל מחדש.",
                name, profiles);

            _events.Enqueue(new TamperEvent
            {
                Kind = TamperKind.BrowserExtensionMissing,
                Detail = $"{name}, פרופיל: {profiles}. הדפדפן נחסם עד שיופעל מחדש והתוסף יותקן."
            });
        }

        foreach (var released in result.Released)
            _log.LogInformation("החסימה של {Process} בגלל תוסף חסר הוסרה.", released);

        return result.NewlyBlocked.Count > 0 || result.Released.Count > 0;
    }

    private BrowserObservation Observe(string process, string userData, IReadOnlyList<string> localAppDataRoots)
    {
        var exe = process + ".exe";
        var since = RunningSince(process);

        if (since is null) return new BrowserObservation(exe, null, []);

        var missing = new List<string>();

        foreach (var root in localAppDataRoots)
            missing.AddRange(ProfilesMissingExtension(Path.Combine(root, userData), _browser.ExtensionId, since.Value));

        return new BrowserObservation(exe, since, missing);
    }

    /// <summary>
    /// מתי עלה הדפדפן: התהליך הוותיק ביותר בשם הזה. הפעלה מחדש
    /// מחליפה את כל התהליכים, ולכן הזמן הזה משתנה רק בה.
    /// </summary>
    private static DateTimeOffset? RunningSince(string processName)
    {
        DateTimeOffset? earliest = null;

        foreach (var p in Process.GetProcessesByName(processName))
        {
            try
            {
                var started = new DateTimeOffset(p.StartTime.ToUniversalTime(), TimeSpan.Zero);
                if (earliest is null || started < earliest) earliest = started;
            }
            catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or NotSupportedException)
            {
                // תהליך שנסגר בין השורות, או שאין הרשאה לקרוא אותו.
            }
            finally
            {
                p.Dispose();
            }
        }

        return earliest;
    }

    /// <summary>
    /// הפרופילים הפעילים בתיקיית נתוני המשתמש שהתוסף אינו מותקן בהם.
    ///
    /// פרופיל פעיל הוא פרופיל שקובץ ההעדפות שלו נכתב מאז שהדפדפן
    /// עלה. פרופיל ישן שלא נפתח אינו נספר: הדפדפן מתקין תוספים רק
    /// בפרופיל שנטען, ובלי ההבחנה הזו פרופיל נשכח היה חוסם את הדפדפן
    /// לתמיד.
    ///
    /// כל כשל בקריאה נחשב "אין מה לדווח". בדיקה שלא הצליחה אינה תוסף חסר.
    /// </summary>
    public static IReadOnlyList<string> ProfilesMissingExtension(
        string userDataDir, string extensionId, DateTimeOffset runningSince)
    {
        var missing = new List<string>();

        try
        {
            if (!Directory.Exists(userDataDir)) return missing;

            foreach (var profile in Directory.GetDirectories(userDataDir))
            {
                var name = Path.GetFileName(profile);

                if (NotBrowsingProfiles.Contains(name, StringComparer.OrdinalIgnoreCase)) continue;

                var preferences = Path.Combine(profile, "Preferences");

                if (!File.Exists(preferences)) continue;
                if (File.GetLastWriteTimeUtc(preferences) < runningSince.UtcDateTime) continue;

                if (!HasExtension(profile, extensionId)) missing.Add(name);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return [];
        }

        return missing;
    }

    private static bool HasExtension(string profileDir, string extensionId)
    {
        var dir = Path.Combine(profileDir, "Extensions", extensionId);

        return Directory.Exists(dir)
            && Directory.GetDirectories(dir).Any(version => File.Exists(Path.Combine(version, "manifest.json")));
    }

    /// <summary>תיקיות AppData\Local של כל המשתמשים במחשב. הסוכן רץ כ-SYSTEM ואין לו משתמש משלו.</summary>
    private IReadOnlyList<string> LocalAppDataRoots()
    {
        var roots = new List<string>();

        try
        {
            using var list = Registry.LocalMachine.OpenSubKey(ProfileListKey);
            if (list is null) return roots;

            foreach (var sid in list.GetSubKeyNames())
            {
                using var key = list.OpenSubKey(sid);

                if (key?.GetValue("ProfileImagePath") is not string path) continue;

                var local = Path.Combine(Environment.ExpandEnvironmentVariables(path), "AppData", "Local");
                if (Directory.Exists(local)) roots.Add(local);
            }
        }
        catch (Exception ex) when (ex is UnauthorizedAccessException or System.Security.SecurityException or IOException)
        {
            _log.LogDebug(ex, "קריאת רשימת המשתמשים נכשלה.");
        }

        return roots;
    }
}
