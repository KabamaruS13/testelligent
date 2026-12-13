Feature: Calculator

  Scenario: Add two numbers
    Given I have entered 2 into the calculator
    And I have entered 3 into the calculator
    When I press add
    Then the result is 5

  @slow
  Scenario: Wrong sum
    Given I have entered 2 into the calculator
    When I press add
    Then the result is 9

  Scenario Outline: Add <a> and <b>
    Given I have entered <a> into the calculator
    And I have entered <b> into the calculator
    When I press add
    Then the result is <sum>

    Examples:
      | a | b | sum |
      | 1 | 2 | 3   |
      | 2 | 2 | 5   |

  Scenario: Reads the environment
    Then the sample variable is on

  Scenario: Not ready yet
    Given it is not ready
