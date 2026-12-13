import Foundation
import XCTest
@testable import Calculator

final class CalculatorXCTests: XCTestCase {
    func testAdds() {
        print("adding 2 and 2")
        XCTAssertEqual(Calculator().add(2, 2), 4)
    }

    func testFails() {
        XCTAssertEqual(Calculator().add(2, 2), 5)
    }

    func testSkipped() throws {
        throw XCTSkip("Not ready")
    }

    func testReadsEnvironment() {
        XCTAssertEqual(ProcessInfo.processInfo.environment["TESTELLIGENT_SAMPLE"], "on")
    }

    func helper() {}
}
