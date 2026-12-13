import CucumberSwift
import Foundation
import Shop
import XCTest

extension Cucumber: @retroactive StepImplementation {
    public var bundle: Bundle { Bundle.module }

    public func setupSteps() {
        var numbers = [Int]()
        var result = 0
        BeforeScenario { _ in
            numbers = []
            result = 0
        }
        Given("I have entered {int} into the calculator") { match, _ in
            numbers.append(try match.first(\.int))
        }
        When("I press add") { _, _ in
            result = numbers.reduce(0) { Calc().add($0, $1) }
        }
        Then("the result is {int}") { match, _ in
            XCTAssertEqual(result, try match.first(\.int))
        }
        Then("the sample variable is on") { _, _ in
            let value = ProcessInfo.processInfo.environment["TESTELLIGENT_SAMPLE"]
            XCTAssertEqual(value, "on")
        }
        Given("it is not ready") { _, _ in
            throw XCTSkip("Not ready")
        }
    }
}
