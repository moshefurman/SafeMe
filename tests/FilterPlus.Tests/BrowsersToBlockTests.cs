using FilterPlus.Core.Policy;
using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// אילו דפדפנים נחסמים בגלל הסינון שבתוסף.
///
/// ההחלטה אינה תלויה בחסימת העקיפות או ברשימה הלבנה: די שאחד
/// מסינוני התוסף פעיל.
/// </summary>
public class BrowsersToBlockTests
{
    [Fact]
    public void Nothing_is_blocked_when_no_extension_filter_is_on()
    {
        Assert.Empty(EgressPlanner.BrowsersToBlock(new BrowserRestrictions()));
    }

    [Theory]
    [InlineData(true, false, false)]
    [InlineData(false, true, false)]
    [InlineData(false, false, true)]
    public void Any_extension_filter_blocks_the_default_browsers(bool audio, bool thumbs, bool ai)
    {
        var browsers = EgressPlanner.BrowsersToBlock(new BrowserRestrictions
        {
            YouTubeAudioOnly = audio,
            YouTubeHideThumbnails = thumbs,
            AiSafeMode = ai,
        });

        Assert.Contains("firefox.exe", browsers);
        Assert.DoesNotContain("chrome.exe", browsers);
        Assert.DoesNotContain("msedge.exe", browsers);
    }

    [Fact]
    public void A_list_from_the_server_replaces_the_default()
    {
        var browsers = EgressPlanner.BrowsersToBlock(new BrowserRestrictions
        {
            AiSafeMode = true,
            BlockedBrowsers = ["newbrowser.exe"],
        });

        Assert.Equal(["newbrowser.exe"], browsers);
    }
}
