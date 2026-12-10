import os

from behave import given, then, when


@given("a new calculator")
def new_calculator(context):
    context.first = context.second = context.result = 0


@given("the first number is {n:d}")
def first_number(context, n):
    context.first = n


@given("the second number is {n:d}")
def second_number(context, n):
    context.second = n


@when("the two numbers are added")
def add(context):
    context.result = context.first + context.second
    print(f"added {context.first} and {context.second}")


@then("the result should be {n:d}")
def result_is(context, n):
    assert context.result == n, f"expected {n} but got {context.result}"


@then('the variable {name} is "{value}"')
def variable_is(context, name, value):
    actual = os.environ.get(name)
    assert actual == value, f"expected {value} but got {actual}"
