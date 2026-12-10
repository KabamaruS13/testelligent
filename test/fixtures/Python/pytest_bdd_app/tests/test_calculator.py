import os

from pytest_bdd import given, parsers, scenario, scenarios, then, when


@scenario("features/rounding.feature", "2.5 rounds to 2")
def test_rounds_half_to_even():
    """Bound by hand, so the function name is our own."""


scenarios("features/calculator.feature")


@given("a new calculator", target_fixture="numbers")
def new_calculator():
    return {}


@given(parsers.parse("the first number is {n:d}"))
def first_number(numbers, n):
    numbers["first"] = n


@given(parsers.parse("the second number is {n:d}"))
def second_number(numbers, n):
    numbers["second"] = n


@when("the two numbers are added")
def add(numbers):
    numbers["result"] = numbers["first"] + numbers["second"]
    print(f"added {numbers['first']} and {numbers['second']}")


@then(parsers.parse("the result should be {n:d}"))
def result_is(numbers, n):
    assert numbers["result"] == n


@then(parsers.parse('the variable {name} is "{value}"'))
def variable_is(name, value):
    actual = os.environ.get(name)
    assert actual == value


@given(parsers.parse("the number {n:f}"), target_fixture="number")
def number(n):
    return n


@then(parsers.parse("rounding gives {n:d}"))
def rounding_gives(number, n):
    assert round(number) == n
