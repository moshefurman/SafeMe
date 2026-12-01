namespace FilterPlus.Core.Models;

/// <summary>
/// הניסוח של יומן הבדיקה שבחלון המצב.
///
/// הכפתור "סנכרן עכשיו" עושה שני דברים ברצף: מושך הגדרות
/// מהשרת, ובודק דרך איזה סינון המחשב מחובר. היו להם שני כפתורים,
/// ואיש לא ידע מה ההבדל ביניהם ובאיזה סדר ללחוץ. היומן הוא מה
/// שמחליף את הידיעה הזו: הוא אומר מה נעשה ומה יצא.
///
/// יושב ב-Core כי הוא לוגיקה טהורה. כל שורה כאן נגזרת ממה שהשירות
/// דיווח — תמונת המצב לפני ואחרי, ודוח הביקורת — ולא ממה שהמגש
/// מניח שקרה.
/// </summary>
public static class CheckLog
{
    public const string ContactingService = "פונה לשירות FilterPlus במחשב…";
    public const string ServiceSilent = "שירות FilterPlus במחשב לא מגיב. הסנכרון לא בוצע.";
    public const string AskingServer = "מבקש מהשרת הגדרות עדכניות…";
    public const string Auditing = "בודק דרך איזה סינון המחשב מחובר…";
    public const string AuditFailed = "בדיקת החיבור לא הושלמה: השירות לא החזיר תשובה.";

    public const string ServerSilent =
        "השרת לא ענה בזמן. ההגדרות נשארו כמו שהיו, והסוכן ינסה שוב מעצמו.";

    public const string NoNetwork = "אי אפשר היה לבדוק את ספק הסינון: אין חיבור לרשת.";

    /// <summary>
    /// האם השורה מדווחת שחלק מהסנכרון לא בוצע.
    ///
    /// חלון המצב מציג בזמן הסנכרון רק סימן פעילות, ובסופו רק את
    /// השורות האלה. סנכרון שהצליח אינו מציג דבר: התוצאה שלו כבר
    /// מופיעה בחלון עצמו. בדיקה שנכשלה אינה תקלה בסנכרון, ויש לה
    /// חלק משלה בחלון.
    /// </summary>
    public static bool IsProblem(string line) =>
        line is ServiceSilent or AuditFailed or ServerSilent or NoNetwork;

    /// <summary>
    /// מה יצא מהפנייה לשרת.
    ///
    /// ההוכחה שהשרת ענה היא שעת הפעימה בתמונת המצב: השירות מעדכן
    /// אותה רק אחרי תשובה. בקשת הרענון עצמה רק מעירה את הלולאה,
    /// ואישור שלה אינו אומר שהשרת הושג.
    /// </summary>
    public static IReadOnlyList<string> ServerStep(StatusSnapshot before, StatusSnapshot after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);

        if (!HeartbeatLanded(before, after))
        {
            return [ServerSilent];
        }

        var lines = new List<string>(3);

        if (after.PolicyVersion != before.PolicyVersion)
        {
            lines.Add(before.PolicyVersion > 0
                ? $"התקבלו הגדרות חדשות מהשרת (גרסה {after.PolicyVersion} במקום {before.PolicyVersion})."
                : $"התקבלו הגדרות מהשרת (גרסה {after.PolicyVersion}).");
        }
        else
        {
            lines.Add(after.PolicyVersion > 0
                ? $"השרת ענה. אין הגדרות חדשות (גרסה {after.PolicyVersion})."
                : "השרת ענה. עוד לא התקבלו הגדרות.");
        }

        if (after.LockoutActive && !before.LockoutActive)
        {
            lines.Add(string.IsNullOrWhiteSpace(after.LockoutReason)
                ? "הגלישה נחסמה."
                : $"הגלישה נחסמה: {after.LockoutReason}");
        }
        else if (!after.LockoutActive && before.LockoutActive)
        {
            lines.Add("חסימת הגלישה שוחררה.");
        }

        if (after.Enforcement != before.Enforcement)
            lines.Add($"מצב האכיפה השתנה ל{EnforcementName(after.Enforcement)}.");

        return lines;
    }

    /// <summary>האם יצאה פעימה שהשרת ענה עליה מאז תחילת הבדיקה.</summary>
    public static bool HeartbeatLanded(StatusSnapshot before, StatusSnapshot after)
    {
        ArgumentNullException.ThrowIfNull(before);
        ArgumentNullException.ThrowIfNull(after);

        if (after.LastHeartbeatUtc is not { } now) return false;

        return before.LastHeartbeatUtc is not { } then || now > then;
    }

    /// <summary>מה מצאה בדיקת החיבור.</summary>
    public static IReadOnlyList<string> AuditStep(AuditReport report)
    {
        ArgumentNullException.ThrowIfNull(report);

        var lines = new List<string>(3);
        var detection = report.Detection;

        if (detection.ProviderId is null)
        {
            lines.Add(detection.DetectionRan
                ? "לא זוהה ספק סינון."
                : NoNetwork);
        }
        else
        {
            var name = string.IsNullOrWhiteSpace(detection.DisplayName)
                ? detection.ProviderId
                : detection.DisplayName;

            var vectors = detection.MatchedVectors;

            lines.Add(vectors.Count == 0
                ? $"ספק הסינון: {name}."
                : $"ספק הסינון: {name}. זוהה לפי: {string.Join(", ", vectors)}.");
        }

        var failures = report.Failures.ToList();

        if (failures.Count == 0)
        {
            lines.Add($"כל הבדיקות עברו ({report.Results.Count}). ציון {report.Score} מתוך 100.");
        }
        else
        {
            var titles = failures
                .Select(f => string.IsNullOrWhiteSpace(f.Title) ? f.ProbeId : f.Title)
                .ToList();

            lines.Add(failures.Count == 1
                ? $"בדיקה אחת נכשלה: {titles[0]}. ציון {report.Score} מתוך 100."
                : $"{failures.Count} בדיקות נכשלו: {string.Join(", ", titles)}. ציון {report.Score} מתוך 100.");
        }

        return lines;
    }

    /// <summary>שורת הסיכום: המצב כפי שהשירות מנסח אותו.</summary>
    public static string Summary(StatusSnapshot after)
    {
        ArgumentNullException.ThrowIfNull(after);

        return string.IsNullOrWhiteSpace(after.Headline)
            ? $"סיום. מצב המחשב: {TrayText.Status(after.Status)}."
            : $"סיום. {after.Headline}";
    }

    private static string EnforcementName(EnforcementMode mode) => mode switch
    {
        EnforcementMode.Enforce => "אכיפה מלאה",
        EnforcementMode.Warn => "התראה בלבד",
        _ => "ניטור בלבד"
    };
}
