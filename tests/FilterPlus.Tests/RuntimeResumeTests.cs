using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;

using FilterPlus.Installer;

using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// הורדה שנקטעת באמצע, מול שרת מקומי אמיתי.
///
/// נמדד בייצור: הורדת סביבת ההרצה דרך השרת נקטעה אחרי כשליש מהקובץ.
/// הבדיקות כאן קוטעות את החיבור בכוונה ובודקות שהקובץ שמתקבל בסוף
/// זהה למקור בית לבית.
/// </summary>
public class RuntimeResumeTests
{
    private static readonly byte[] Payload = RandomNumberGenerator.GetBytes(3 * 1024 * 1024);

    [Fact]
    public async Task A_cut_download_continues_from_where_it_stopped()
    {
        var requests = new List<string?>();

        using var server = new CuttingServer(honorRange: true, cutAfter: 1024 * 1024, requests);

        var (ok, bytes) = await Download(server.Url);

        Assert.True(ok);
        Assert.Equal(Payload, bytes);

        // הבקשה השנייה ביקשה רק את מה שחסר, ולא את הקובץ כולו
        Assert.Null(requests[0]);
        Assert.StartsWith("bytes=", requests[1]);
        Assert.NotEqual("bytes=0-", requests[1]);
    }

    [Fact]
    public async Task A_source_that_ignores_ranges_is_downloaded_again_from_the_start()
    {
        var requests = new List<string?>();

        using var server = new CuttingServer(honorRange: false, cutAfter: 1024 * 1024, requests);

        var (ok, bytes) = await Download(server.Url);

        Assert.True(ok);
        Assert.Equal(Payload, bytes);
    }

    [Fact]
    public async Task A_source_that_always_cuts_gives_up_instead_of_looping()
    {
        using var server = new CuttingServer(honorRange: false, cutAfter: 1024, [], cutEveryTime: true);

        var (ok, _) = await Download(server.Url);

        Assert.False(ok);
    }

    private static async Task<(bool Ok, byte[] Bytes)> Download(string url)
    {
        var target = Path.Combine(Path.GetTempPath(), $"resume-{Guid.NewGuid():N}.bin");

        try
        {
            var engine = new InstallEngine(new Progress<InstallProgress>(_ => { }))
            {
                RetryDelay = TimeSpan.FromMilliseconds(20)
            };

            var ok = await engine.DownloadRuntimeAsync(url, target, CancellationToken.None);

            return (ok, File.Exists(target) ? await File.ReadAllBytesAsync(target) : []);
        }
        finally
        {
            File.Delete(target);
        }
    }

    /// <summary>
    /// שרת HTTP מינימלי על שקע גולמי, כדי שאפשר יהיה לסגור את החיבור
    /// באמצע הגוף. HttpListener מסיים תגובה בצורה מסודרת, וזה בדיוק
    /// מה שלא קורה כשהורדה נקטעת.
    /// </summary>
    private sealed class CuttingServer : IDisposable
    {
        private readonly TcpListener _listener = new(IPAddress.Loopback, 0);
        private readonly CancellationTokenSource _stop = new();

        public string Url { get; }

        public CuttingServer(bool honorRange, int cutAfter, List<string?> requests, bool cutEveryTime = false)
        {
            _listener.Start();
            Url = $"http://127.0.0.1:{((IPEndPoint)_listener.LocalEndpoint).Port}/runtime.exe";

            _ = Task.Run(async () =>
            {
                var served = 0;

                while (!_stop.IsCancellationRequested)
                {
                    using var client = await _listener.AcceptTcpClientAsync(_stop.Token);
                    using var stream = client.GetStream();
                    using var reader = new StreamReader(stream, leaveOpen: true);

                    string? range = null;

                    while (await reader.ReadLineAsync() is { Length: > 0 } line)
                    {
                        if (line.StartsWith("Range:", StringComparison.OrdinalIgnoreCase))
                            range = line["Range:".Length..].Trim();
                    }

                    lock (requests) requests.Add(range);

                    var from = honorRange && range is not null
                        ? int.Parse(range["bytes=".Length..].TrimEnd('-'))
                        : 0;

                    var head = from > 0
                        ? $"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {from}-{Payload.Length - 1}/{Payload.Length}\r\n"
                        : "HTTP/1.1 200 OK\r\n";

                    head += $"Content-Length: {Payload.Length - from}\r\nConnection: close\r\n\r\n";

                    await stream.WriteAsync(System.Text.Encoding.ASCII.GetBytes(head));

                    // הבקשה הראשונה נקטעת באמצע; הבאות מסתיימות, אלא אם התבקש אחרת
                    var cut = cutEveryTime || served == 0;
                    var count = cut ? Math.Min(cutAfter, Payload.Length - from) : Payload.Length - from;

                    await stream.WriteAsync(Payload.AsMemory(from, count));
                    await stream.FlushAsync();

                    served++;

                    // סגירה קשה, כדי שהלקוח יראה חיבור שנקטע ולא סוף תקין
                    client.Client.LingerState = new LingerOption(true, 0);
                }
            });
        }

        public void Dispose()
        {
            _stop.Cancel();
            _listener.Stop();
        }
    }
}
