import XCTest
@testable import ClaudeLedger

final class LoginItemsTests: XCTestCase {
    func testServicePlistNameFollowsBundleID() {
        XCTAssertEqual(LoginItems.servicePlistName(bundleID: "com.joeblackwaslike.ClaudeLedger.dev"), "com.joeblackwaslike.ClaudeLedger.dev.service.plist")
        XCTAssertEqual(LoginItems.servicePlistName(bundleID: "com.joeblackwaslike.ClaudeLedger"), "com.joeblackwaslike.ClaudeLedger.service.plist")
    }
}
