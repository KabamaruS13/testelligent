using Reqnroll;
using NUnit.Framework;

namespace ReqnrollNUnit.StepDefinitions;

[Binding]
public sealed class CalculatorSteps
{
    private int first, second, result;
    private double number;

    [Given("a new calculator")]
    public void NewCalculator() { first = second = result = 0; }

    [Given("the first number is {int}")]
    public void FirstNumber(int n) => first = n;

    [Given("the second number is {int}")]
    public void SecondNumber(int n) => second = n;

    [When("the two numbers are added")]
    public void Add() { result = first + second; Console.WriteLine($"added {first} and {second}"); }

    [Then("the result should be {int}")]
    public void ResultIs(int expected) => Assert.That(result, Is.EqualTo(expected));

    [Then("the variable {word} is {string}")]
    public void VariableIs(string name, string value) => Assert.That(Environment.GetEnvironmentVariable(name), Is.EqualTo(value));

    [Given("the number {double}")]
    public void Number(double n) => number = n;

    [Then("rounding gives {int}")]
    public void Rounding(int expected) => Assert.That((int)Math.Round(number), Is.EqualTo(expected));
}
