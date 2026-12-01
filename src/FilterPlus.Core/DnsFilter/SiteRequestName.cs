namespace FilterPlus.Core.DnsFilter;

/// <summary>
/// שם DNS שנושא בקשה לאשר אתר.
///
/// דף החסימה שבדפדפן צריך לומר לסוכן "ביקשו לאשר את example.com".
/// לדף אין ערוץ אל הסוכן: הוא רץ בדפדפן, בהרשאות המשתמש. מה שכן
/// יש לו הוא שאלת DNS, וכל שאלה במחשב ברשימה לבנה מגיעה לשרת
/// השמות של הסוכן. לכן הבקשה היא שאלה על שם מיוחד:
///
///     r-&lt;אקראי&gt;.example.com.ask.filterplus.co.il
///
/// התווית הראשונה אקראית, כדי שמטמון ה-DNS של הדפדפן ושל Windows
/// לא יבלע לחיצה שנייה על אותו אתר. שרת השמות עונה "אין שם כזה"
/// ורושם את הבקשה; דבר אינו נפתח.
///
/// כל תוכנה במחשב יכולה לשאול שם כזה, ולכן בקשה אינה מאשרת דבר.
/// היא רק שורה שמי שמנהל את החשבון רואה ומחליט עליה.
/// </summary>
public static class SiteRequestName
{
    public const string Suffix = ".ask.filterplus.co.il";

    private const string NoncePrefix = "r-";

    /// <summary>מחלץ את האתר המבוקש. false לשם שאינו בקשה, או שאינו תקין.</summary>
    public static bool TryParse(string? name, out string domain)
    {
        domain = "";

        if (string.IsNullOrEmpty(name)) return false;

        var lower = name.TrimEnd('.').ToLowerInvariant();

        if (!lower.EndsWith(Suffix, StringComparison.Ordinal)) return false;

        var inner = lower[..^Suffix.Length];
        var dot = inner.IndexOf('.');

        if (dot <= NoncePrefix.Length || !inner.StartsWith(NoncePrefix, StringComparison.Ordinal))
            return false;

        if (DomainMatcher.Normalize(inner[(dot + 1)..]) is not { } asked) return false;

        // בקשה לאשר את שם הבקשות עצמו, או את Filter+, אינה בקשה.
        if (asked.EndsWith("filterplus.co.il", StringComparison.Ordinal)) return false;

        domain = asked;

        return true;
    }

    /// <summary>האם השם שייך למנגנון הבקשות, גם אם אינו תקין.</summary>
    public static bool IsRequestName(string? name) =>
        name is not null
        && name.TrimEnd('.').EndsWith(Suffix, StringComparison.OrdinalIgnoreCase);
}
