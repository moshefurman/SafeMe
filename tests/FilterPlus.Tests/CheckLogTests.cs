using FilterPlus.Core.Models;

namespace FilterPlus.Tests;

/// <summary>
/// יומן הבדיקה שבחלון המצב.
///
/// השורות הן מה שמחליף את שני הכפתורים שהיו, ולכן הן חייבות לומר
/// את מה שקרה ולא את מה שהתבקש: בקשת רענון שהתקבלה אינה שרת שענה.
/// </summary>
public class CheckLogTests
{
    private static readonly DateTimeOffset T0 = new(2026, 11, 30, 9, 0, 0, TimeSpan.Zero);

    private static StatusSnapshot Snapshot(int policy, DateTimeOffset? heartbeat) => new()
    {
        PolicyVersion = policy,
        LastHeartbeatUtc = heartbeat,
        Status = SecurityStatus.Safe
    };

    [Fact]
    public void A_refresh_request_alone_is_not_a_server_answer()
    {
        // הפעימה לא זזה: השרת לא ענה, גם אם הבקשה עצמה התקבלה בשירות
        var lines = CheckLog.ServerStep(Snapshot(14, T0), Snapshot(14, T0));

        Assert.Single(lines);
        Assert.Contains("לא ענה", lines[0]);
    }

    [Fact]
    public void A_newer_heartbeat_with_the_same_policy_says_nothing_changed()
    {
        var lines = CheckLog.ServerStep(Snapshot(14, T0), Snapshot(14, T0.AddSeconds(3)));

        Assert.Single(lines);
        Assert.Contains("אין הגדרות חדשות", lines[0]);
        Assert.Contains("14", lines[0]);
    }

    [Fact]
    public void A_new_policy_version_is_named_with_both_numbers()
    {
        var lines = CheckLog.ServerStep(Snapshot(14, T0), Snapshot(15, T0.AddSeconds(3)));

        Assert.Contains("15", lines[0]);
        Assert.Contains("14", lines[0]);
        Assert.Contains("חדשות", lines[0]);
    }

    [Fact]
    public void A_first_heartbeat_counts_as_an_answer()
    {
        Assert.True(CheckLog.HeartbeatLanded(Snapshot(0, null), Snapshot(1, T0)));
        Assert.False(CheckLog.HeartbeatLanded(Snapshot(0, null), Snapshot(0, null)));
    }

    [Fact]
    public void A_lockout_that_arrived_with_the_answer_is_reported()
    {
        var after = Snapshot(14, T0.AddSeconds(3));
        after.LockoutActive = true;
        after.LockoutReason = "הרשת לא אושרה";

        var lines = CheckLog.ServerStep(Snapshot(14, T0), after);

        Assert.Contains(lines, l => l.Contains("נחסמה") && l.Contains("הרשת לא אושרה"));
    }

    [Fact]
    public void A_released_lockout_is_reported()
    {
        var before = Snapshot(14, T0);
        before.LockoutActive = true;

        var lines = CheckLog.ServerStep(before, Snapshot(14, T0.AddSeconds(3)));

        Assert.Contains(lines, l => l.Contains("שוחררה"));
    }

    [Fact]
    public void The_audit_names_the_provider_and_how_it_was_recognized()
    {
        var report = new AuditReport
        {
            Score = 100,
            Detection = new ProviderDetection
            {
                ProviderId = "etrog", DisplayName = "אתרוג", AsnMatch = true, HttpMarkerMatch = true
            }
        };

        report.Results.Add(new ProbeResult { ProbeId = "provider-identity", Kind = "ProviderIdentity", Outcome = ProbeOutcome.Pass });

        var lines = CheckLog.AuditStep(report);

        Assert.Contains("אתרוג", lines[0]);
        Assert.Contains("ספק הקו", lines[0]);
        Assert.Contains("כותרת חסימה", lines[0]);
        Assert.Contains("כל הבדיקות עברו", lines[1]);
    }

    [Fact]
    public void No_provider_and_no_network_are_two_different_lines()
    {
        var notFound = new AuditReport { Detection = new ProviderDetection { DetectionRan = true } };
        var couldNotCheck = new AuditReport { Detection = new ProviderDetection { DetectionRan = false } };

        Assert.Contains("לא זוהה", CheckLog.AuditStep(notFound)[0]);
        Assert.Contains("אין חיבור", CheckLog.AuditStep(couldNotCheck)[0]);
    }

    [Fact]
    public void Failed_probes_are_listed_by_title()
    {
        var report = new AuditReport { Score = 40, Detection = new ProviderDetection { DetectionRan = true } };

        report.Results.Add(new ProbeResult
        {
            ProbeId = "provider-identity", Kind = "ProviderIdentity",
            Outcome = ProbeOutcome.Fail, Title = "זיהוי ספק סינון"
        });

        var lines = CheckLog.AuditStep(report);

        Assert.Contains(lines, l => l.Contains("בדיקה אחת נכשלה") && l.Contains("זיהוי ספק סינון") && l.Contains("40"));
    }
}
