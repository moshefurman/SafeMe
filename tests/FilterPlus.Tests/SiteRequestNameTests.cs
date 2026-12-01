using FilterPlus.Core.DnsFilter;
using Xunit;

namespace FilterPlus.Tests;

public class SiteRequestNameTests
{
    [Theory]
    [InlineData("r-8f3a.example.com.ask.filterplus.co.il", "example.com")]
    [InlineData("r-1.www.example.co.il.ask.filterplus.co.il.", "www.example.co.il")]
    [InlineData("R-ABC.Example.COM.ASK.FilterPlus.co.il", "example.com")]
    public void Reads_the_requested_site(string name, string expected)
    {
        Assert.True(SiteRequestName.TryParse(name, out var domain));
        Assert.Equal(expected, domain);
    }

    [Theory]
    [InlineData("example.com")]
    [InlineData("ask.filterplus.co.il")]
    [InlineData("example.com.ask.filterplus.co.il")]          // בלי תווית אקראית
    [InlineData("r-.example.com.ask.filterplus.co.il")]       // תווית אקראית ריקה
    [InlineData("r-1.com.ask.filterplus.co.il")]              // תווית אחת אינה אתר
    [InlineData("r-1.api.filterplus.co.il.ask.filterplus.co.il")]
    [InlineData("r-1.example.com.ask.filterplus.co.il.evil.com")]
    [InlineData("")]
    [InlineData(null)]
    public void Rejects_what_is_not_a_request(string? name)
    {
        Assert.False(SiteRequestName.TryParse(name, out _));
    }

    [Fact]
    public void A_malformed_request_is_still_recognised_as_one()
    {
        // כדי ששרת השמות יענה עליו בעצמו ולא ישלח אותו הלאה.
        Assert.True(SiteRequestName.IsRequestName("junk.ask.filterplus.co.il"));
        Assert.False(SiteRequestName.IsRequestName("api.filterplus.co.il"));
    }
}
