using FilterPlus.Service.Browser;
using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// אילו פרופילים נספרים כ"התוסף חסר", לפי מה שיש בדיסק.
/// </summary>
public sealed class BrowserExtensionPresenceTests : IDisposable
{
    private const string Id = "fpemgidgnkghmdccmnlfjcoonjdnpnog";

    private readonly string _userData = Path.Combine(Path.GetTempPath(), "fp-presence-" + Guid.NewGuid().ToString("N"));
    private readonly DateTimeOffset _started = DateTimeOffset.UtcNow.AddMinutes(-10);

    public void Dispose()
    {
        try { Directory.Delete(_userData, recursive: true); } catch (IOException) { }
    }

    private string Profile(string name, DateTimeOffset preferencesWritten)
    {
        var dir = Path.Combine(_userData, name);
        Directory.CreateDirectory(dir);

        var prefs = Path.Combine(dir, "Preferences");
        File.WriteAllText(prefs, "{}");
        File.SetLastWriteTimeUtc(prefs, preferencesWritten.UtcDateTime);

        return dir;
    }

    private static void Install(string profileDir, string version = "1.2.1_0", bool withManifest = true)
    {
        var dir = Path.Combine(profileDir, "Extensions", Id, version);
        Directory.CreateDirectory(dir);

        if (withManifest) File.WriteAllText(Path.Combine(dir, "manifest.json"), "{}");
    }

    private IReadOnlyList<string> Missing() =>
        BrowserExtensionPresence.ProfilesMissingExtension(_userData, Id, _started);

    [Fact]
    public void A_browser_that_was_never_used_has_nothing_missing()
    {
        Assert.Empty(Missing());
    }

    [Fact]
    public void An_active_profile_with_the_extension_is_fine()
    {
        Install(Profile("Default", _started.AddMinutes(1)));

        Assert.Empty(Missing());
    }

    [Fact]
    public void An_active_profile_without_the_extension_is_reported()
    {
        Profile("Default", _started.AddMinutes(1));

        Assert.Equal(["Default"], Missing());
    }

    [Fact]
    public void An_extension_folder_with_no_installed_version_counts_as_missing()
    {
        // מה שנשאר אחרי שהדפדפן הסיר את התוסף ולא התקין מחדש.
        Install(Profile("Default", _started.AddMinutes(1)), withManifest: false);

        Assert.Equal(["Default"], Missing());
    }

    [Fact]
    public void A_profile_the_running_browser_has_not_loaded_is_ignored()
    {
        Install(Profile("Default", _started.AddMinutes(1)));
        Profile("Profile 7", _started.AddDays(-400));

        Assert.Empty(Missing());
    }

    [Fact]
    public void The_profile_picker_and_guest_folders_are_not_browsing_profiles()
    {
        Install(Profile("Default", _started.AddMinutes(1)));
        Profile("System Profile", _started.AddMinutes(1));
        Profile("Guest Profile", _started.AddMinutes(1));

        Assert.Empty(Missing());
    }

    [Fact]
    public void Folders_that_are_not_profiles_are_ignored()
    {
        Install(Profile("Default", _started.AddMinutes(1)));
        Directory.CreateDirectory(Path.Combine(_userData, "Crashpad"));

        Assert.Empty(Missing());
    }
}
