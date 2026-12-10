@calculator
Feature: Calculator
  Simple arithmetic, to check that scenarios show up as tests.

Background:
  Given a new calculator

Scenario: Add two numbers
  Given the first number is 50
  And the second number is 70
  When the two numbers are added
  Then the result should be 120

@slow
Scenario: Adding goes wrong
  Given the first number is 2
  And the second number is 2
  When the two numbers are added
  Then the result should be 5

@ignore
Scenario: Not ready yet
  Given the first number is 1

Scenario Outline: Add <a> and <b>
  Given the first number is <a>
  And the second number is <b>
  When the two numbers are added
  Then the result should be <sum>

  Examples:
    | a | b | sum |
    | 1 | 2 | 3   |
    | 2 | 2 | 5   |

  @edge
  Examples: Negative numbers
    | a  | b  | sum |
    | -1 | -2 | -3  |

Scenario: Reads the environment
  Then the variable TESTELLIGENT_SAMPLE is "on"
