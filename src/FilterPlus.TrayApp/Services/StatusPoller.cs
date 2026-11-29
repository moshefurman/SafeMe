using FilterPlus.Core.Ipc;
using FilterPlus.Core.Models;
using FilterPlus.Core.Policy;

namespace FilterPlus.TrayApp.Services;

/// <summary>
/// דוגם את סטטוס הסוכן דרך ה-IPC ומפרסם אותו לשאר הרכיבים.
///
/// כשהשירות אינו זמין מוצג סטטוס אפור עם הסבר, במקום להיעלם בשקט.
/// המשתמש תמיד צריך לדעת אם ההגנה פעילה או לא.
/// </summary>
public sealed class StatusPoller : IDisposable
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(5);

    private readonly IpcClient _client = new();
    private readonly CancellationTokenSource _cts = new();

    private Task? _loop;

    /// <summary>הסטטוס האחרון שהתקבל.</summary>
    public StatusSnapshot Current { get; private set; } = new()
    {
        Status = SecurityStatus.Unknown,
        Headline = "מתחבר לשירות FilterPlus..."
    };

    /// <summary>true אם השירות הגיב בדגימה האחרונה.</summary>
    public bool ServiceReachable { get; private set; }

    public event Action<StatusSnapshot>? StatusChanged;

    public void Start() => _loop ??= Task.Run(() => PollLoopAsync(_cts.Token));

    /// <summary>מבקש מהשירות ביקורת מיידית ומחזיר את הדוח.</summary>
    public async Task<AuditReport?> RequestAuditAsync()
    {
        try
        {
            return await _client.SendAsync<AuditReport>(IpcOps.RunAuditNow, null, _cts.Token);
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>
    /// מבקש מהשירות פעימה מיידית מול השרת, כדי לקלוט אישור רשת או
    /// שינוי מדיניות בלי להמתין למחזור הבא. מחזיר true אם הבקשה
    /// התקבלה. הקליטה עצמה מתעדכנת בדגימה הבאה.
    /// </summary>
    public async Task<bool> RequestRefreshAsync()
    {
        try
        {
            var response = await _client.SendAsync(IpcOps.RefreshNow, null, _cts.Token);
            return response.Ok;
        }
        catch (Exception)
        {
            return false;
        }
    }

    /// <summary>כמה זמן מחכים לתשובת השרת לפני שממשיכים בלעדיה.</summary>
    private static readonly TimeSpan ServerWait = TimeSpan.FromSeconds(12);

    private int _checking;

    /// <summary>
    /// הבדיקה המלאה שמאחורי הכפתור היחיד: הגדרות מהשרת, ואז בדיקת
    /// החיבור. כל שלב מדווח ליומן מה נעשה ומה יצא.
    ///
    /// הסדר אינו שרירותי. כללי זיהוי הספק מגיעים עם ההגדרות, ולכן
    /// בדיקה שרצה לפני הרענון הייתה בודקת לפי הכללים הישנים.
    ///
    /// כשהשרת אינו עונה הבדיקה ממשיכה: בדיקת החיבור אינה תלויה בו,
    /// והיא מה שהמשתמש רואה.
    ///
    /// מחזיר false כשבדיקה אחרת כבר רצה, ואז היומן אינו נכתב.
    /// </summary>
    public async Task<bool> RunFullCheckAsync(Action<string> log)
    {
        if (Interlocked.Exchange(ref _checking, 1) == 1) return false;

        try
        {
            log(CheckLog.ContactingService);

            await PollOnceAsync(_cts.Token);

            var before = Current;

            if (!ServiceReachable || !await RequestRefreshAsync())
            {
                log(CheckLog.ServiceSilent);
                return true;
            }

            log(CheckLog.AskingServer);

            var after = await WaitForHeartbeatAsync(before);

            foreach (var line in CheckLog.ServerStep(before, after)) log(line);

            log(CheckLog.Auditing);

            var report = await RequestAuditAsync();

            await PollOnceAsync(_cts.Token);

            if (report is null)
            {
                log(CheckLog.AuditFailed);
                return true;
            }

            foreach (var line in CheckLog.AuditStep(report)) log(line);

            log(CheckLog.Summary(Current));

            return true;
        }
        finally
        {
            Interlocked.Exchange(ref _checking, 0);
        }
    }

    /// <summary>
    /// מחכה שהפעימה שביקשנו תחזור מהשרת.
    ///
    /// קודם הייתה כאן המתנה קבועה של שנייה וחצי ואחריה "עודכן
    /// מהשרת" — בלי לבדוק אם השרת ענה. על קו איטי ההודעה הופיעה
    /// לפני שהפעימה חזרה, וכשהשרת לא היה זמין היא הופיעה בכל זאת.
    /// </summary>
    private async Task<StatusSnapshot> WaitForHeartbeatAsync(StatusSnapshot before)
    {
        var deadline = DateTime.UtcNow + ServerWait;

        while (DateTime.UtcNow < deadline)
        {
            try
            {
                await Task.Delay(TimeSpan.FromMilliseconds(500), _cts.Token);
            }
            catch (OperationCanceledException)
            {
                break;
            }

            await PollOnceAsync(_cts.Token);

            if (CheckLog.HeartbeatLanded(before, Current)) break;
        }

        return Current;
    }

    private async Task PollLoopAsync(CancellationToken ct)
    {
        while (!ct.IsCancellationRequested)
        {
            await PollOnceAsync(ct);

            try
            {
                await Task.Delay(PollInterval, ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    }

    public async Task PollOnceAsync(CancellationToken ct)
    {
        try
        {
            var snapshot = await _client.SendAsync<StatusSnapshot>(IpcOps.GetStatus, null, ct);

            if (snapshot is null) return;

            ServiceReachable = true;
            Current = snapshot;

            StatusChanged?.Invoke(snapshot);
        }
        catch (OperationCanceledException)
        {
            // כיבוי
        }
        catch (Exception)
        {
            ServiceReachable = false;

            Current = new StatusSnapshot
            {
                Status = SecurityStatus.Unknown,
                Headline = "שירות FilterPlus אינו פעיל. ההגנה אינה בתוקף."
            };

            StatusChanged?.Invoke(Current);
        }
    }

    public void Dispose()
    {
        _cts.Cancel();

        try
        {
            _loop?.Wait(TimeSpan.FromSeconds(2));
        }
        catch (Exception)
        {
            // סגירה בכל מקרה
        }

        _cts.Dispose();
    }
}
