using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.CompilerServices;
using FilterPlus.Service.DnsFilter;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace FilterPlus.Tests;

/// <summary>
/// ההעברה לשרתי השמות, מול שרתים אמיתיים על הלולאה המקומית.
///
/// נמדד בשטח שהשאלה חיכתה לשרת הראשון שתי שניות לפני שפנתה לשני.
/// הבדיקות כאן מודדות זמן אמיתי, כי הזמן הוא כל העניין.
/// </summary>
[Collection("dns-loopback")]
public class DnsForwardHedgeTests
{
    private static readonly IPAddress Silent = IPAddress.Parse("127.0.0.61");
    private static readonly IPAddress Silent2 = IPAddress.Parse("127.0.0.62");
    private static readonly IPAddress Answering = IPAddress.Parse("127.0.0.63");

    // כותרת DNS מינימלית: 12 בתים, והמזהה בשני הראשונים
    private static readonly byte[] Query = [0xAB, 0xCD, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1];

    private static Socket? Bind(IPAddress address)
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Dgram, ProtocolType.Udp);

        try
        {
            socket.Bind(new IPEndPoint(address, 53));
            return socket;
        }
        catch (SocketException)
        {
            socket.Dispose();
            return null;
        }
    }

    /// <summary>שרת שמחזיר את השאלה כמו שהיא, אחרי השהיה.</summary>
    private static void Echo(Socket socket, int delayMs, CancellationToken ct) => _ = Task.Run(async () =>
    {
        var buffer = new byte[512];

        try
        {
            while (!ct.IsCancellationRequested)
            {
                var got = await socket.ReceiveFromAsync(
                    buffer, SocketFlags.None, new IPEndPoint(IPAddress.Any, 0), ct);

                var reply = buffer.AsSpan(0, got.ReceivedBytes).ToArray();
                var to = got.RemoteEndPoint;

                _ = Task.Run(async () =>
                {
                    await Task.Delay(delayMs);
                    try { await socket.SendToAsync(reply, SocketFlags.None, to); } catch { /* נסגר */ }
                });
            }
        }
        catch (Exception ex) when (ex is OperationCanceledException or ObjectDisposedException or SocketException)
        {
            // הבדיקה נגמרה
        }
    });

    private static async Task<(byte[]? Answer, double Ms)> Forward(params IPAddress[] servers)
    {
        var gate = (DnsGate)RuntimeHelpers.GetUninitializedObject(typeof(DnsGate));

        typeof(DnsGate)
            .GetField("_log", BindingFlags.Instance | BindingFlags.NonPublic)!
            .SetValue(gate, NullLogger<DnsGate>.Instance);

        var method = typeof(DnsGate).GetMethod("ForwardAsync", BindingFlags.Instance | BindingFlags.NonPublic)!;
        var clock = Stopwatch.StartNew();

        var answer = await (Task<byte[]?>)method.Invoke(
            gate, [Query, (IReadOnlyList<IPAddress>)servers, false, CancellationToken.None])!;

        return (answer, clock.Elapsed.TotalMilliseconds);
    }

    [Fact]
    public async Task Silent_first_server_costs_half_a_second_not_two()
    {
        using var silent = Bind(Silent);
        using var answering = Bind(Answering);

        // פורט 53 תפוס במחשב הזה. אין מה למדוד.
        if (silent is null || answering is null) return;

        using var stop = new CancellationTokenSource();
        Echo(answering, delayMs: 0, stop.Token);

        var (answer, ms) = await Forward(Silent, Answering);

        Assert.NotNull(answer);
        Assert.InRange(ms, 400, 1500);
    }

    [Fact]
    public async Task Answering_first_server_is_not_delayed()
    {
        using var answering = Bind(Answering);
        using var silent = Bind(Silent);

        if (silent is null || answering is null) return;

        using var stop = new CancellationTokenSource();
        Echo(answering, delayMs: 0, stop.Token);

        var (answer, ms) = await Forward(Answering, Silent);

        Assert.NotNull(answer);
        Assert.InRange(ms, 0, 400);
    }

    [Fact]
    public async Task Slow_first_server_still_wins_when_second_is_silent()
    {
        using var slow = Bind(Answering);
        using var silent = Bind(Silent);

        if (slow is null || silent is null) return;

        using var stop = new CancellationTokenSource();
        Echo(slow, delayMs: 900, stop.Token);

        var (answer, ms) = await Forward(Answering, Silent);

        Assert.NotNull(answer);
        Assert.InRange(ms, 800, 1800);
    }

    [Fact]
    public async Task All_silent_gives_up_after_the_server_timeout()
    {
        using var a = Bind(Silent);
        using var b = Bind(Silent2);

        if (a is null || b is null) return;

        var (answer, ms) = await Forward(Silent, Silent2);

        Assert.Null(answer);
        Assert.InRange(ms, 1900, 3500);
    }

    [Fact]
    public async Task No_servers_returns_null()
    {
        var (answer, _) = await Forward();

        Assert.Null(answer);
    }
}

[CollectionDefinition("dns-loopback", DisableParallelization = true)]
public class DnsLoopbackCollection;
