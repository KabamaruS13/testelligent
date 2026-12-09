Feature: Rounding & "precision" (v2)

Rule: Halves round to even

  Scenario: 2.5 rounds to 2
    Given the number 2.5
    Then rounding gives 2

  Example: 3.5 rounds to 4
    Given the number 3.5
    Then rounding gives 4

Rule: Odd names still work

  Scenario: Handles well-known edge-cases... and, commas!
    Given the number 1.0
    Then rounding gives 1

  Scenario: Ünïcode café   with  spaces_and_snake_case
    Given the number 7.2
    Then rounding gives 7
