using System.Text.Json;
using FilterPlus.Core.DnsFilter;
using FilterPlus.Core.Policy;
using Xunit;

namespace FilterPlus.Tests;

public class BlacklistRuleTests
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    [Fact]
    public void Missing_blacklist_is_empty()
    {
        var policy = JsonSerializer.Deserialize<EnforcementPolicy>("{}", Web)!;

        Assert.Empty(policy.Blacklist.Domains);
    }

    [Fact]
    public void Blacklist_is_read_from_policy()
    {
        var policy = JsonSerializer.Deserialize<EnforcementPolicy>(
            """{"blacklist":{"domains":["bad.example","worse.example"]}}""", Web)!;

        Assert.Equal(["bad.example", "worse.example"], policy.Blacklist.Domains);
    }

    [Theory]
    [InlineData("bad.example", true)]
    [InlineData("www.bad.example", true)]
    [InlineData("a.b.bad.example", true)]
    [InlineData("notbad.example", false)]
    [InlineData("bad.example.org", false)]
    public void Entry_blocks_itself_and_everything_under_it(string name, bool blocked)
    {
        var matcher = new DomainMatcher(["bad.example"]);

        Assert.Equal(blocked, matcher.Matches(name));
    }
}
