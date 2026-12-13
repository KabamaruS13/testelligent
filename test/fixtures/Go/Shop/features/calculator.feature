Feature: Calculator

  Scenario: Add two numbers
    Given the numbers 1 and 2
    Then the sum is 3

  @slow
  Scenario: Wrong sum
    Given the numbers 1 and 1
    Then the sum is 3

  Scenario Outline: Add <a> and <b>
    Given the numbers <a> and <b>
    Then the sum is <sum>

    Examples:
      | a | b | sum |
      | 1 | 2 | 3   |
      | 2 | 2 | 5   |

  Scenario: Reads the environment
    Given the sample variable is on
