using FilterPlus.Core.Policy;
using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// מתי דפדפן שהתוסף חסר בו נחסם, ומתי הוא משתחרר.
/// </summary>
public class ExtensionPresenceTrackerTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 22, 20, 0, 0, TimeSpan.Zero);

    private static BrowserObservation Brave(DateTimeOffset? since, params string[] missing) =>
        new("brave.exe", since, missing);

    [Fact]
    public void A_browser_with_the_extension_is_never_blocked()
    {
        var tracker = new ExtensionPresenceTracker();

        var result = tracker.Observe([Brave(Start)], Start.AddHours(5));

        Assert.Empty(result.Blocked);
        Assert.Empty(result.NewlyBlocked);
    }

    [Fact]
    public void A_missing_extension_is_tolerated_during_the_grace_window()
    {
        var tracker = new ExtensionPresenceTracker();

        tracker.Observe([Brave(Start, "Default")], Start);
        var result = tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace - TimeSpan.FromSeconds(1));

        Assert.Empty(result.Blocked);
    }

    [Fact]
    public void The_grace_window_starts_when_the_gap_is_first_seen_not_when_the_browser_started()
    {
        // דפדפן שרץ כבר ימים כשהסינון הופעל: גם הוא מקבל חלון להתקין.
        var tracker = new ExtensionPresenceTracker();
        var seenAt = Start.AddDays(9);

        tracker.Observe([Brave(Start, "Default")], seenAt);
        var result = tracker.Observe([Brave(Start, "Default")], seenAt.AddSeconds(30));

        Assert.Empty(result.Blocked);
    }

    [Fact]
    public void A_browser_still_missing_the_extension_after_the_window_is_blocked_and_reported_once()
    {
        var tracker = new ExtensionPresenceTracker();

        tracker.Observe([Brave(Start, "Default")], Start);
        var blocked = tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);
        var later = tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace + TimeSpan.FromMinutes(10));

        Assert.Equal(["brave.exe"], blocked.Blocked);
        Assert.Single(blocked.NewlyBlocked);
        Assert.Equal(["brave.exe"], later.Blocked);
        Assert.Empty(later.NewlyBlocked);
    }

    [Fact]
    public void Restarting_a_blocked_browser_releases_it_so_it_can_install_the_extension()
    {
        var tracker = new ExtensionPresenceTracker();
        tracker.Observe([Brave(Start, "Default")], Start);
        tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);

        var restarted = Start.AddMinutes(10);
        var result = tracker.Observe([Brave(restarted, "Default")], restarted.AddSeconds(5));

        Assert.Empty(result.Blocked);
        Assert.Equal(["brave.exe"], result.Released);
    }

    [Fact]
    public void A_restarted_browser_that_still_lacks_the_extension_is_blocked_and_reported_again()
    {
        var tracker = new ExtensionPresenceTracker();
        tracker.Observe([Brave(Start, "Default")], Start);
        tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);

        var restarted = Start.AddMinutes(10);
        tracker.Observe([Brave(restarted, "Default")], restarted);
        var result = tracker.Observe([Brave(restarted, "Default")], restarted + ExtensionPresenceTracker.Grace);

        Assert.Equal(["brave.exe"], result.Blocked);
        Assert.Single(result.NewlyBlocked);
    }

    [Fact]
    public void Installing_the_extension_releases_the_browser()
    {
        var tracker = new ExtensionPresenceTracker();
        tracker.Observe([Brave(Start, "Default")], Start);
        tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);

        var result = tracker.Observe([Brave(Start)], Start.AddMinutes(20));

        Assert.Empty(result.Blocked);
        Assert.Equal(["brave.exe"], result.Released);
    }

    [Fact]
    public void A_closed_browser_is_forgotten()
    {
        var tracker = new ExtensionPresenceTracker();
        tracker.Observe([Brave(Start, "Default")], Start);
        tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);

        var result = tracker.Observe([Brave(null)], Start.AddMinutes(20));

        Assert.Empty(result.Blocked);
    }

    [Fact]
    public void Each_browser_is_judged_on_its_own()
    {
        var tracker = new ExtensionPresenceTracker();
        BrowserObservation[] seen = [Brave(Start, "Default"), new("chrome.exe", Start, [])];

        tracker.Observe(seen, Start);
        var result = tracker.Observe(seen, Start + ExtensionPresenceTracker.Grace);

        Assert.Equal(["brave.exe"], result.Blocked);
    }

    [Fact]
    public void Turning_the_filter_off_releases_everything()
    {
        var tracker = new ExtensionPresenceTracker();
        tracker.Observe([Brave(Start, "Default")], Start);
        tracker.Observe([Brave(Start, "Default")], Start + ExtensionPresenceTracker.Grace);

        var result = tracker.Clear();

        Assert.Empty(result.Blocked);
        Assert.Equal(["brave.exe"], result.Released);
        Assert.Empty(tracker.Blocked);
    }
}
