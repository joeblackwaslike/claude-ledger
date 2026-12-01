import XCTest
@testable import ClaudeLedgerSpike

final class SchemeHandlerTests: XCTestCase {
    let root = URL(fileURLWithPath: "/bundle/web")

    func testRoutesApiPrefix() {
        XCTAssertEqual(LedgerRoute.resolve(URL(string: "ledger://app/api/health")!, webRoot: root), .socket("/health"))
        XCTAssertEqual(LedgerRoute.resolve(URL(string: "ledger://app/api/echo")!, webRoot: root), .socket("/echo"))
    }

    func testRoutesBundledFile() {
        XCTAssertEqual(
            LedgerRoute.resolve(URL(string: "ledger://app/index.html")!, webRoot: root),
            .file(root.appendingPathComponent("index.html")))
        XCTAssertEqual(
            LedgerRoute.resolve(URL(string: "ledger://app/")!, webRoot: root),
            .file(root.appendingPathComponent("index.html")))
    }

    func testRejectsTraversalAndForeignHosts() {
        XCTAssertEqual(LedgerRoute.resolve(URL(string: "ledger://app/../secret")!, webRoot: root), .notFound)
        XCTAssertEqual(LedgerRoute.resolve(URL(string: "ledger://evil/index.html")!, webRoot: root), .notFound)
    }
}
