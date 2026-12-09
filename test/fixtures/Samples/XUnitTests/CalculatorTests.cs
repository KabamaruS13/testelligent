using Xunit.Abstractions;

namespace Samples.XUnit;

public class CalculatorTests
{
    private readonly ITestOutputHelper output;

    public CalculatorTests(ITestOutputHelper output) => this.output = output;

    [Fact]
    public void Adds()
    {
        output.WriteLine("adding 2 and 2");
        Assert.Equal(4, 2 + 2);
    }

    [Fact]
    [Trait("Category", "Slow")]
    public void Fails()
    {
        Assert.Equal(5, 2 + 2);
    }

    [Fact(Skip = "Not ready")]
    public void Skipped()
    {
    }

    [Theory]
    [InlineData(1, 2, 3)]
    [InlineData(2, 2, 5)]
    public void AddsMany(int a, int b, int sum)
    {
        Assert.Equal(sum, a + b);
    }

    [Fact]
    public void ReadsEnvironment()
    {
        Assert.Equal("on", Environment.GetEnvironmentVariable("TESTELLIGENT_SAMPLE"));
    }

    public class Nested
    {
        [Fact]
        public void InnerPasses() => Assert.True(true);
    }
}
