namespace FilterPlus.Core.Policy;

/// <summary>מה נראה בדפדפן אחד ברגע הבדיקה.</summary>
/// <param name="ProcessName">שם קובץ ההרצה, למשל brave.exe.</param>
/// <param name="RunningSince">מתי עלה הדפדפן שרץ כרגע, או null כשאינו רץ.</param>
/// <param name="ProfilesMissingExtension">פרופילים פעילים שהתוסף אינו מותקן בהם.</param>
public sealed record BrowserObservation(
    string ProcessName,
    DateTimeOffset? RunningSince,
    IReadOnlyList<string> ProfilesMissingExtension);

/// <summary>מה השתנה בבדיקה אחת.</summary>
/// <param name="Blocked">כל הדפדפנים שחסומים כרגע.</param>
/// <param name="NewlyBlocked">דפדפנים שנחסמו בבדיקה הזו. כל אחד הוא אירוע לדיווח.</param>
/// <param name="Released">דפדפנים שהיו חסומים ושוחררו בבדיקה הזו.</param>
public sealed record ExtensionPresenceResult(
    IReadOnlyList<string> Blocked,
    IReadOnlyList<BrowserObservation> NewlyBlocked,
    IReadOnlyList<string> Released);

/// <summary>
/// מחליט מתי דפדפן שהתוסף חסר בו נחסם.
///
/// הסוכן כותב לרישום הוראה להתקין את התוסף, והדפדפן הוא שמתקין.
/// ההוראה יכולה להיות במקומה והתוסף בכל זאת לא: נמדד בשטח Brave
/// שרץ תשעה ימים בלי התוסף, אחרי שהדפדפן הסיר אותו ולא התקין מחדש.
/// כל אותו זמן סינון מנועי ה-AI לא פעל, ודבר לא דווח.
///
/// הכלל:
///   - דפדפן שרץ ובפרופיל פעיל שלו אין תוסף מקבל חלון חסד. התקנה
///     רגילה נמשכת שניות, והחלון נועד לה.
///   - עבר החלון והתוסף עדיין חסר: הדפדפן נחסם, והדבר מדווח.
///   - דפדפן חסום אינו יכול להוריד את התוסף, ולכן החסימה לבדה הייתה
///     נועלת אותו לתמיד. הפעלה מחדש של הדפדפן משחררת אותו ונותנת
///     חלון חדש. אם התוסף הותקן בו, הוא נשאר פתוח; אם לא, הוא נחסם
///     שוב ומדווח שוב. מי שמפעיל מחדש שוב ושוב משאיר סימן בכל פעם.
///
/// המחלקה מחזיקה רק את ההחלטה. איסוף התצפיות נעשה מחוצה לה.
/// </summary>
public sealed class ExtensionPresenceTracker
{
    /// <summary>כמה זמן דפדפן רץ בלי התוסף לפני שהוא נחסם.</summary>
    public static readonly TimeSpan Grace = TimeSpan.FromMinutes(3);

    private sealed class Entry
    {
        public DateTimeOffset RunningSince;
        public DateTimeOffset MissingSince;
        public bool Blocked;
    }

    private readonly Dictionary<string, Entry> _entries = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>שמות קובצי ההרצה שחסומים כרגע.</summary>
    public IReadOnlyList<string> Blocked =>
        [.. _entries.Where(e => e.Value.Blocked).Select(e => e.Key).OrderBy(n => n, StringComparer.OrdinalIgnoreCase)];

    /// <summary>שוכח הכול. לשימוש כשהסינון שבתוסף כבוי.</summary>
    public ExtensionPresenceResult Clear()
    {
        var released = Blocked;
        _entries.Clear();
        return new ExtensionPresenceResult([], [], released);
    }

    public ExtensionPresenceResult Observe(IEnumerable<BrowserObservation> observations, DateTimeOffset now)
    {
        ArgumentNullException.ThrowIfNull(observations);

        var newlyBlocked = new List<BrowserObservation>();
        var released = new List<string>();

        foreach (var seen in observations)
        {
            _entries.TryGetValue(seen.ProcessName, out var entry);

            // לא רץ, או שהתוסף במקומו: אין מה לזכור.
            if (seen.RunningSince is not { } since || seen.ProfilesMissingExtension.Count == 0)
            {
                if (entry is { Blocked: true }) released.Add(seen.ProcessName);
                _entries.Remove(seen.ProcessName);
                continue;
            }

            // דפדפן שהופעל מחדש מתחיל חלון חדש, גם אם היה חסום.
            if (entry is null || entry.RunningSince != since)
            {
                if (entry is { Blocked: true }) released.Add(seen.ProcessName);

                _entries[seen.ProcessName] = new Entry { RunningSince = since, MissingSince = now };
                continue;
            }

            if (entry.Blocked || now - entry.MissingSince < Grace) continue;

            entry.Blocked = true;
            newlyBlocked.Add(seen);
        }

        return new ExtensionPresenceResult(Blocked, newlyBlocked, released);
    }
}
