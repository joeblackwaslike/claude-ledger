import XCTest
@testable import ClaudeLedgerSpike

final class TitleTests: XCTestCase {
    private func title(_ json: String) -> String { Model.title(from: Data(json.utf8)) }

    func testWeeklyPreferred() {
        XCTAssertEqual(title(#"{"state":"ok","fiveHour":{"usedPct":13,"resetsAt":"x"},"weekly":{"usedPct":21,"resetsAt":"x"}}"#), "wk 21%")
    }

    func testFiveHourWhenNoWeekly() {
        XCTAssertEqual(title(#"{"state":"ok","fiveHour":{"usedPct":13,"resetsAt":"x"}}"#), "5h 13%")
    }

    func testSignInStates() {
        XCTAssertEqual(title(#"{"state":"no-credentials"}"#), "Sign in")
        XCTAssertEqual(title(#"{"state":"expired"}"#), "Sign in")
    }

    func testUnavailableAndGarbage() {
        XCTAssertEqual(title(#"{"state":"unavailable","reason":"net"}"#), "—")
        XCTAssertEqual(title("nope"), "—")
    }
}
