import Foundation
import Testing
@testable import Calculator

extension Tag {
    @Tag static var slow: Self
}

@Suite("Calculator suite")
struct CalculatorSuite {
    let calculator = Calculator()

    @Test func adds() {
        print("adding 2 and 2")
        #expect(calculator.add(2, 2) == 4)
    }

    @Test(.tags(.slow)) func fails() {
        #expect(calculator.add(2, 2) == 5)
    }

    @Test(.disabled("Not ready")) func skipped() {}

    @Test("Adds many", arguments: [(1, 2, 3), (2, 2, 5)])
    func addsMany(a: Int, b: Int, sum: Int) {
        #expect(calculator.add(a, b) == sum)
    }

    @Test func readsEnvironment() {
        #expect(ProcessInfo.processInfo.environment["TESTELLIGENT_SAMPLE"] == "on")
    }

    @Suite struct Nested {
        @Test func works() {
            #expect(true)
        }
    }
}

@Test func freeStanding() async throws {
    try await Task.sleep(nanoseconds: 1_000)
}

// @Test func commentedOut() {}
let text = "@Test func inAString() {}"
