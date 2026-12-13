import Shop
import XCTest

final class PlainTests: XCTestCase {
    func testPlain() {
        XCTAssertEqual(Calc().add(1, 1), 2)
    }
}
