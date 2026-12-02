using System.Text.Json;
using System.Text.Json.Serialization;

namespace FilterPlus.Core.Policy;

/// <summary>
/// שמות שחסומים תמיד.
///
/// הרשימה אינה של החשבון אלא של הפלטפורמה: היא מגיעה במדיניות
/// הבסיס, זהה בכל מחשב, ואין בפורטל של הלקוח דרך לשנות אותה. היא
/// גוברת על הרשימה הלבנה: שם שנמצא בשתיהן חסום.
///
/// האכיפה היא בשרת השמות המקומי, כמו ברשימה הלבנה. כשיש כאן שם אחד
/// לפחות השרת רץ תמיד, גם כשהרשימה הלבנה כבויה, ועונה "אין שם כזה"
/// על כל שם שברשימה ועל כל מה שמתחתיו.
/// </summary>
public sealed class BlacklistRule
{
    /// <summary>כל ערך חוסם את עצמו ואת כל מה שמתחתיו.</summary>
    public List<string> Domains { get; set; } = new();

    [JsonExtensionData]
    public Dictionary<string, JsonElement>? Unknown { get; set; }
}
