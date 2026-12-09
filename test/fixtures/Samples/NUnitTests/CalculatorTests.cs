namespace Samples.NUnit
{
    [TestFixture]
    public class CalculatorTests
    {
        [Test]
        public void Adds()
        {
            TestContext.Out.WriteLine("adding 2 and 2");
            Assert.That(2 + 2, Is.EqualTo(4));
        }

        [Test, Category("Slow")]
        public void Fails()
        {
            Assert.That(2 + 2, Is.EqualTo(5));
        }

        [Test]
        [Ignore("Not ready")]
        public void Skipped()
        {
        }

        [TestCase(1, 2, 3)]
        [TestCase(2, 2, 5)]
        public void AddsMany(int a, int b, int sum)
        {
            Assert.That(a + b, Is.EqualTo(sum));
        }

        [Test]
        public void ReadsEnvironment()
        {
            Assert.That(Environment.GetEnvironmentVariable("TESTELLIGENT_SAMPLE"), Is.EqualTo("on"));
        }
    }
}
