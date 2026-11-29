using FilterPlus.Core.Policy;
using FilterPlus.Service.Audit;

namespace FilterPlus.Tests;

/// <summary>
/// כללי הזיהוי שנוסעים עם הסוכן.
///
/// עד כה כל כלל הגיע מהשרת, ורשימה ריקה לא נראתה כמו "אינני יודע"
/// אלא כמו "לא זוהה ספק מאושר" — כלומר כמו מחשב לא מסונן. סוכן
/// שהותקן בלי לקבל מדיניות הכריז שהחיבור אינו מסונן בזמן שהמשתמש
/// גלש דרך רימון.
///
/// זה הכיוון הגרוע מבין השניים: הוא גורר אזהרה, ובמצב אכיפה גם
/// חסימה, על מחשב מוגן לחלוטין.
/// </summary>
public class BuiltInProviderTests
{
    [Fact]
    public void Default_policy_can_recognize_something()
    {
        var providers = PolicyBundle.CreateDefault().Providers;

        Assert.NotEmpty(providers);

        /*
         * כל כלל מוטבע חייב וקטור חי.
         *
         * כלל בלי דרך להתאים הוא רשומה שנראית כמו זיהוי ואינה
         * מזהה דבר — בדיוק המצב שהבדיקה הזו נועדה למנוע.
         */
        foreach (var p in providers)
        {
            Assert.False(string.IsNullOrWhiteSpace(p.Id));
            Assert.NotNull(p.TlsIssuer);
            Assert.NotEmpty(p.TlsIssuer!.Patterns);
            Assert.NotEmpty(p.TlsIssuer.Probes);
        }
    }

    /// <summary>
    /// המנפיקים האמיתיים, כפי שנמדדו מתוך הרשתות עצמן.
    ///
    /// לא מחרוזות שהומצאו לבדיקה: השורה של נטפרי הועתקה מתעודה
    /// שנצפתה בשטח. תבנית שתפסיק להתאים לה תיפול כאן, ולא אצל
    /// משתמש שרואה "אינו מסונן" בזמן שהוא מסונן.
    /// </summary>
    [Theory]
    [InlineData("netfree", "CN=\"NetFree Node Intermediate CA, 019 Telzar\"")]
    // נמדד מהמחשב עצמו ב-1.9.2026, מול www.bet365.com דרך רימון
    [InlineData("rimon", "E=support@netspark.com, CN=www.netspark.com, OU=Netspark R182, O=Netspark, L=New York, S=New York, C=US")]
    public void Built_in_patterns_match_real_issuers(string providerId, string issuer)
    {
        var rule = PolicyBundle.BuiltInProviders().Single(p => p.Id == providerId);

        Assert.Contains(rule.TlsIssuer!.Patterns, pattern => Wildcard.IsMatch(issuer, pattern));
    }

    /// <summary>
    /// אתרוג יושבת על הרשת של רימון, עם אותה תעודה ואותה כותרת.
    /// מה שמבדיל הוא יעד ההפניה בדף החסימה בלבד.
    ///
    /// הגופים כאן הם מה שנמדד: הראשון מקו של אתרוג ב-29.11.2026,
    /// השני הצורה שנמדדה מקו של רימון ב-3.9.2026.
    /// </summary>
    [Theory]
    [InlineData(
        "window.location=\"https://safepage.etrog.net.il/?a=block/block1&level=5&url=http%3A%2F%2Fxvideo.com%2F&cause=url_level&urllevel=-40\"",
        "etrog")]
    [InlineData(
        "window.location=\"https://safepage.neto.net.il/?level=-30&cause=url_level&urllevel=-35\"",
        "rimon")]
    public void A_block_page_is_claimed_by_one_provider_only(string body, string expected)
    {
        var claimed = PolicyBundle.BuiltInProviders()
            .Where(p => p.HttpMarkers is not null && Claims(p.HttpMarkers!, body))
            .Select(p => p.Id)
            .ToList();

        Assert.Equal([expected], claimed);
    }

    [Fact]
    public void Etrog_level_is_not_read()
    {
        // הקורא לוקח מארחים גם מהכתובת הראשית, ולכן שניהם ריקים
        var markers = PolicyBundle.BuiltInProviders().Single(p => p.Id == "etrog").HttpMarkers!;

        Assert.True(string.IsNullOrWhiteSpace(markers.Url));
        Assert.Empty(markers.LevelHosts);
    }

    /// <summary>אותה הכרעה כמו ב-NetworkIdentityAuditor, על גוף נתון.</summary>
    private static bool Claims(HttpMarkerRule markers, string body)
    {
        // כותרת עם כוכבית מתאימה לכל דף חסימה מהרשת הזו, ולכן אסורה
        Assert.Empty(markers.Headers);

        bool Has(string marker) => body.Contains(marker, StringComparison.OrdinalIgnoreCase);

        if (!string.IsNullOrWhiteSpace(markers.Url) && markers.BodyContains.Any(Has)) return true;

        return markers.Probes.Any(probe =>
            !probe.BodyNotContains.Any(Has) &&
            probe.BodyContains.Count > 0 && probe.BodyContains.Any(Has));
    }

    [Fact]
    public void A_stranger_is_not_matched()
    {
        // ספק אקראי אינו אמור להתאים לאף כלל מוטבע
        const string issuer = "CN=R3, O=Let's Encrypt";

        foreach (var p in PolicyBundle.BuiltInProviders())
            Assert.DoesNotContain(p.TlsIssuer!.Patterns, x => Wildcard.IsMatch(issuer, x));
    }
}
