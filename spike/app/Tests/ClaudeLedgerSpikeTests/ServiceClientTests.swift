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

final class DeadSocketTests: XCTestCase {
    func testMissingSocketThrows() async {
        do {
            _ = try await ServiceClient(socketPath: "/tmp/cl-none-\(UUID().uuidString.prefix(6)).sock").get("/health")
            XCTFail("expected throw")
        } catch {}
    }

    func testPeerThatClosesImmediatelyThrows() async throws {
        let path = "/tmp/cl-dead-\(UUID().uuidString.prefix(6)).sock"
        let srv = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { buf in _ = path.withCString { strncpy(buf.baseAddress!.assumingMemoryBound(to: CChar.self), $0, 100) } }
        _ = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(srv, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
        listen(srv, 1)
        DispatchQueue.global().async { close(accept(srv, nil, nil)) }
        defer { close(srv); unlink(path) }
        do {
            _ = try await ServiceClient(socketPath: path).post("/echo", json: Data(repeating: 65, count: 1 << 20))
            XCTFail("expected throw")
        } catch {}
    }
}
