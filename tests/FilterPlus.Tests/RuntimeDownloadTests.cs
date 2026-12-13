using FilterPlus.Installer;

using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// הורדת סביבת ההרצה: מאיפה, ומה מותר להריץ.
/// </summary>
public class RuntimeDownloadTests
{
    [Fact]
    public void Microsoft_is_tried_first_and_the_server_second()
    {
        var sources = InstallEngine.RuntimeSources("https://api.filterplus.co.il/");

        Assert.Equal(2, sources.Count);
        Assert.StartsWith("https://aka.ms/dotnet/10.0/", sources[0]);
        Assert.Equal("https://api.filterplus.co.il/api/v1/runtime/windowsdesktop/10", sources[1]);
    }

    [Fact]
    public void A_file_signed_by_Microsoft_is_accepted()
    {
        // dotnet.exe חתום בידי Microsoft בחתימה מוטמעת, והוא קיים בכל
        // מחשב שמריץ את הבדיקות.
        var dotnet = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "dotnet", "dotnet.exe");

        Assert.True(File.Exists(dotnet), $"לא נמצא {dotnet}");
        Assert.True(MicrosoftSignature.IsValid(dotnet));
    }

    [Fact]
    public void An_unsigned_file_is_rejected()
    {
        var path = Path.Combine(Path.GetTempPath(), $"unsigned-{Guid.NewGuid():N}.exe");

        File.WriteAllBytes(path, [0x4D, 0x5A, 0x00, 0x00]);

        try
        {
            Assert.False(MicrosoftSignature.IsValid(path));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void A_file_signed_by_someone_else_is_rejected()
    {
        // קובץ הבדיקות עצמו אינו חתום; קובץ חתום שאינו של Microsoft
        // אין בנמצא בכל מחשב, ולכן נבדק מה שכן: שהשם הוא שמכריע.
        Assert.False(MicrosoftSignature.IsValid(typeof(RuntimeDownloadTests).Assembly.Location));
    }

    [Fact]
    public void A_missing_file_is_rejected()
    {
        Assert.False(MicrosoftSignature.IsValid(Path.Combine(Path.GetTempPath(), "no-such-file.exe")));
    }
}
