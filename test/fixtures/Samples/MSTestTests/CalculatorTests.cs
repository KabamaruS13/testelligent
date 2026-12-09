namespace Samples.MSTest;

[TestClass]
public sealed class CalculatorTests
{
    public TestContext TestContext { get; set; } = null!;

    [TestMethod]
    public void Adds()
    {
        Console.WriteLine("adding 2 and 2");
        Assert.AreEqual(4, 2 + 2);
    }

    [TestMethod]
    [TestCategory("Slow")]
    public void Fails()
    {
        Assert.AreEqual(5, 2 + 2);
    }

    [TestMethod]
    [Ignore("Not ready")]
    public void Skipped()
    {
    }

    [TestMethod]
    [DataRow(1, 2, 3)]
    [DataRow(2, 2, 5)]
    public void AddsMany(int a, int b, int sum)
    {
        Assert.AreEqual(sum, a + b);
    }

    [TestMethod]
    public void ReadsEnvironment()
    {
        Assert.AreEqual("on", Environment.GetEnvironmentVariable("TESTELLIGENT_SAMPLE"));
    }
}
