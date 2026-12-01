using FilterPlus.Core.Models;
using FilterPlus.Core.Policy;

namespace FilterPlus.Tests;

/// <summary>
/// הכיתוב על האייקון.
///
/// זה המקום היחיד במוצר שההורה רואה בלי לפתוח דבר, ולכן מה שנכתב
/// בו הוא החלטה ולא נוחות. השאלה שהוא שואל כשהוא מרחף מעל האייקון
/// אינה "האם מוגן" אלא "דרך מה אני יוצא, וזה מה שהגדרתי?".
/// </summary>
public sealed class TrayTooltipTests
{
    private static StatusSnapshot Snapshot(
        string? provider = "רימון", int? level = null) => new()
    {
        Status = SecurityStatus.Safe,
        ProviderDisplayName = provider,
        Headline = "החיבור מסונן",
        FilterLevel = level is null ? null : new FilterLevel { Account = level },
    };

    [Fact]
    public void ProviderComesFirst()
    {
        Assert.StartsWith("FilterPlus · רימון", TrayText.Tooltip(Snapshot()));
    }

    /// <summary>
    /// הכיתוב על האייקון אינו מפרש את רמת הסינון.
    ///
    /// היה כאן סולם שתרגם את המספר למילים, והוא הומצא: חשבון שרימון
    /// מגדירה כ"בסיסי" הוצג כ"סינון מחמיר". מספר לא מובן הוא בעיה,
    /// מילה שגויה היא נזק.
    /// </summary>
    [Fact]
    public void DoesNotInterpretTheLevel()
    {
        var text = TrayText.Tooltip(Snapshot(level: -30));

        Assert.DoesNotContain("מחמיר", text);
        Assert.DoesNotContain("-30", text);
        Assert.Contains("רימון", text);
    }

    [Fact]
    public void WithoutAProviderTheStatusLeads()
    {
        var text = TrayText.Tooltip(Snapshot(provider: null));

        Assert.StartsWith("FilterPlus · ", text);
        Assert.Contains("החיבור מסונן", text);
    }

    /// <summary>
    /// Windows חותך את הכיתוב, ולכן החיתוך נעשה כאן ובאופן צפוי.
    /// כיתוב ארוך מדי היה נחתך באמצע מילה בידי מערכת ההפעלה.
    /// </summary>
    [Fact]
    public void NeverExceedsWhatWindowsShows()
    {
        var long_ = Snapshot(provider: new string('א', 200), level: -35);

        Assert.True(TrayText.Tooltip(long_).Length <= 62);
    }

    /// <summary>
    /// הרמה שנשלחת לשרת מושווית שם בין פעימות, ולכן היא ערך יציב
    /// בלי ניסוח: שם הדרגה, או המספר לבדו.
    /// </summary>
    [Fact]
    public void The_level_sent_to_the_server_is_a_bare_value()
    {
        Assert.Equal("בסיסית", TrayText.LevelForServer(new FilterPlus.Core.Policy.FilterLevel { Name = "בסיסית", Account = -30 }));
        Assert.Equal("-30", TrayText.LevelForServer(new FilterPlus.Core.Policy.FilterLevel { Account = -30 }));
        Assert.Null(TrayText.LevelForServer(new FilterPlus.Core.Policy.FilterLevel { Required = -35 }));
        Assert.Null(TrayText.LevelForServer(null));
    }

    /// <summary>
    /// ברשימה לבנה הכיתוב אומר "רשימה לבנה", ולא את שם הספק.
    ///
    /// המחשב מוגן על ידי הרשימה. שם הספק שהופיע כאן נראה כאילו
    /// הפעלת הרשימה לא שינתה דבר.
    /// </summary>
    [Fact]
    public void WhitelistReplacesTheProvider()
    {
        var text = TrayText.Tooltip(new StatusSnapshot
        {
            Status = SecurityStatus.Whitelist,
            ProviderDisplayName = "רימון",
            Headline = "גלישה לרשימה לבנה בלבד (65 אתרים מאושרים).",
        });

        Assert.StartsWith("FilterPlus · רשימה לבנה", text);
        Assert.DoesNotContain("רימון", text);
        Assert.True(text.Length <= TrayText.MaxTooltip);
    }
}
