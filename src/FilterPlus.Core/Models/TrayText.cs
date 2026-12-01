using FilterPlus.Core.Policy;

namespace FilterPlus.Core.Models;

/// <summary>
/// הטקסט שההורה רואה בלי לפתוח דבר.
///
/// יושב ב-Core ולא במגש כי הוא לוגיקה טהורה — ומפני שהוא המקום
/// היחיד שנקרא בלי שביקשו אותו, ולכן דווקא הוא צריך להיות נבדק.
/// </summary>
public static class TrayText
{
    /// <summary>Windows חותך את הכיתוב על האייקון. החיתוך נעשה כאן, ובאופן צפוי.</summary>
    public const int MaxTooltip = 62;

    public static string Status(SecurityStatus status) => status switch
    {
        SecurityStatus.Safe => "מוגן",
        SecurityStatus.LowFilter => "סינון חלקי",
        SecurityStatus.Unfiltered => "אינו מסונן",
        SecurityStatus.Blocked => "חסום",
        SecurityStatus.Whitelist => "רשימה לבנה",
        _ => "לא ידוע"
    };

    /// <summary>
    /// מה שנכתב על האייקון.
    ///
    /// שם הספק ראשון, ולא הסטטוס. "מוגן" לבדו אינו עונה על השאלה
    /// שההורה שואל כשהוא מרחף מעל האייקון — הוא רוצה לדעת דרך מה
    /// המחשב יוצא, ואם זה מה שהוא הגדיר.
    ///
    /// המקום קצוב, ולכן הסדר כאן הוא סדר החשיבות: מה שנחתך ראשון
    /// הוא הפרט הפחות חשוב.
    /// </summary>
    public static string Tooltip(StatusSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);

        /*
         * רשימה לבנה קודמת לשם הספק.
         *
         * מחשב ברשימה לבנה מוגן על ידי הרשימה, לא על ידי הספק. שם
         * הספק כאן אמר "רימון" למי שהפעיל את ההגנה המחמירה ביותר,
         * כאילו דבר לא השתנה.
         */
        if (snapshot.Status == SecurityStatus.Whitelist)
            return "FilterPlus · רשימה לבנה" + "\n" + "אתרים מאושרים בלבד";

        var head = snapshot.ProviderDisplayName ?? snapshot.ProviderId;

        var first = head is null
            ? $"FilterPlus · {Status(snapshot.Status)}"
            : $"FilterPlus · {head}";

        var second = head is null ? snapshot.Headline : LevelLine(snapshot);

        var tooltip = string.IsNullOrWhiteSpace(second)
            ? first
            : first + "\n" + second;

        return tooltip.Length > MaxTooltip ? tooltip[..MaxTooltip] : tooltip;
    }

    /// <summary>
    /// השורה השנייה: המצב, ואיתו הרמה כשהיא ידועה.
    ///
    /// הרמה היא מה שמבדיל בין "מסונן" לבין "מסונן כמו שהגדרתי".
    /// העקיפה שקשה לתפוס אינה ניתוק הסינון אלא החלשתו בשקט, והמספר
    /// הזה הוא מה שהופך אותה לנראית.
    /// </summary>
    private static string LevelLine(StatusSnapshot snapshot)
    {
        var status = Status(snapshot.Status);

        if (snapshot.FilterLevel is not { Account: { } account }) return status;

        return status;
    }

    /// <summary>
    /// השורה התחתונה בתג הצף: מי מסנן, ובאיזו דרגה.
    ///
    /// זהו הטקסט היחיד שנמצא על המסך כל הזמן, בלי ריחוף ובלי לחיצה,
    /// ולכן הוא ההודעה שהמוצר מוסר לאורך היום.
    ///
    /// הוא הראה את הציון, שהוא המספר הפחות מעניין מבין השלושה: הוא
    /// אומר כמה מהבדיקות שלנו עברו. הדרגה אומרת כמה הספק עצמו
    /// מחמיר — וזה מה שההורה הגדיר ומה שהוא בא לוודא.
    ///
    /// הדרגה מצטרפת לשם ואינה מחליפה אותו. "רמה -30" לבדה אינה
    /// אומרת דבר בלי לדעת של מי.
    /// </summary>
    public static string BadgeDetail(StatusSnapshot snapshot)
    {
        ArgumentNullException.ThrowIfNull(snapshot);

        var name = snapshot.ProviderDisplayName ?? snapshot.ProviderId;

        /*
         * בלי רמה, עד שיהיה מה לומר עליה.
         *
         * התג נקרא במבט חטוף. מספר גולמי אינו נקרא שם, ומילה שאינה
         * מבוססת על הדרגות של הספק תטעה — וכבר הטעתה. שם הספק לבדו
         * הוא מה שנכון להציג עד אז.
         */
        // שם הדרגה כפי שהספק כותב אותו. אין כאן פרשנות של מספר.
        var level = snapshot.FilterLevel?.Name;

        return snapshot.Status switch
        {
            SecurityStatus.Safe or SecurityStatus.LowFilter when name is not null =>
                level is null ? name : $"{name} · {level}",

            // בלי ספק מזוהה אין מה לצרף, והציון הוא כל מה שיש
            SecurityStatus.Safe => $"ציון {snapshot.Score}",
            SecurityStatus.LowFilter => $"ציון {snapshot.Score} מתוך 100",

            SecurityStatus.Unfiltered => "החיבור אינו מוגן",
            SecurityStatus.Blocked => "נעילה פעילה",
            SecurityStatus.Whitelist => "אתרים מאושרים בלבד",
            _ => "אין קשר לשירות"
        };
    }

    /*
     * ─────────────────────────────────────────── רמת הסינון
     *
     * כאן היה סולם שתרגם את המספר למילים: "סינון מחמיר", "בינוני",
     * "מקל". הוא הומצא, ולא נבדק מול הדרגות שהספק עצמו מציג.
     *
     * והוא טעה. חשבון שרימון מגדירה כ"בסיסי" הוצג כ"סינון מחמיר" —
     * כלומר ההפך. הורה שרואה את זה מסיק שהסינון חזק ממה שהגדיר,
     * וזו בדיוק ההטעיה שהמוצר קיים כדי למנוע.
     *
     * מספר לא מובן הוא בעיה. מילה שגויה היא נזק, ולכן אין כאן סולם
     * עד שיהיה מיפוי אמיתי לשמות שהספק מציג במרכז הניהול שלו.
     */

    /// <summary>
    /// רמת הסינון כפי שהספק מדווח אותה, בלי פרשנות.
    ///
    /// המספר לבדו אינו מובן, וזה חסרון אמיתי — אבל הוא נכון. עד
    /// שיהיה מיפוי לשמות שהספק מציג, זה מה שאפשר לומר בלי לשקר.
    /// </summary>
    /// <summary>
    /// הרמה כפי שהיא נשלחת לשרת: שם הדרגה, ובהיעדרו המספר לבדו.
    ///
    /// בלי ניסוח. השרת שומר את הערך ומשווה אותו בין פעימות, ולכן
    /// הוא חייב להיות יציב; את המילים שסביבו מוסיף הפורטל.
    /// </summary>
    public static string? LevelForServer(Policy.FilterLevel? level) =>
        level is null ? null
            : !string.IsNullOrWhiteSpace(level.Name) ? level.Name.Trim()
            : level.Account is { } n ? n.ToString(System.Globalization.CultureInfo.InvariantCulture)
            : null;

    public static string LevelAsReported(Policy.FilterLevel level) =>
        level.Name ?? (level.Account is { } n ? $"{n} (כפי שהספק מדווח)" : "לא נקראה");
}
