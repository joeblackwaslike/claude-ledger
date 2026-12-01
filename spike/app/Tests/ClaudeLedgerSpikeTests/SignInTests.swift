import XCTest
@testable import ClaudeLedgerSpike

final class SignInTests: XCTestCase {
    func testDetectsPasteCodePrompt() {
        XCTAssertTrue(SignIn.needsPastedCode("Paste code here if prompted > "))
        XCTAssertTrue(SignIn.needsPastedCode("Enter the authorization code:"))
    }

    func testBrowserFlowNeedsNoCode() {
        XCTAssertFalse(SignIn.needsPastedCode("Opening browser to sign in...\nLogin successful"))
        XCTAssertFalse(SignIn.needsPastedCode(""))
    }
}
