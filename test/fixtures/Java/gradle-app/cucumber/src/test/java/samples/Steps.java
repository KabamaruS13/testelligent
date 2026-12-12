package samples;

import static org.junit.jupiter.api.Assertions.assertEquals;

import io.cucumber.java.en.Given;
import io.cucumber.java.en.Then;
import io.cucumber.java.en.When;

public class Steps {
    private int first;
    private int second;
    private int result;

    @Given("a new calculator")
    public void newCalculator() {
        first = second = result = 0;
    }

    @Given("the first number is {int}")
    public void first(int n) {
        first = n;
    }

    @Given("the second number is {int}")
    public void second(int n) {
        second = n;
    }

    @When("the two numbers are added")
    public void add() {
        result = first + second;
        System.out.println("added " + first + " and " + second);
    }

    @Then("the result should be {int}")
    public void resultIs(int n) {
        assertEquals(n, result);
    }

    @Then("the variable {word} is {string}")
    public void variableIs(String name, String value) {
        assertEquals(value, System.getenv(name));
    }
}
