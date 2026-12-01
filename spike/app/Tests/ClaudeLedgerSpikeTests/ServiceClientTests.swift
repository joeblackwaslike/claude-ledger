import XCTest
@testable import ClaudeLedgerSpike

final class ServiceClientTests: XCTestCase {
    var process: Process?
    var dir = ""

    override func setUp() async throws {
        dir = "/tmp/cl-\(UUID().uuidString.prefix(8))"
        let binary = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/claude-ledger-service")
        let p = Process()
        p.executableURL = binary
        p.environment = ["CLAUDE_LEDGER_DIR": dir, "PATH": "/usr/bin:/bin"]
        try p.run()
        process = p
        for _ in 0..<50 where !FileManager.default.fileExists(atPath: dir + "/ledger.sock") {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }

    override func tearDown() {
        process?.terminate()
        try? FileManager.default.removeItem(atPath: dir)
    }

    func testGetHealth() async throws {
        let data = try await ServiceClient(socketPath: dir + "/ledger.sock").get("/health")
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"ok":true}"#)
    }

    func testPostEcho() async throws {
        let data = try await ServiceClient(socketPath: dir + "/ledger.sock")
            .post("/echo", json: Data(#"{"a":1}"#.utf8))
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"a":1}"#)
    }
}
