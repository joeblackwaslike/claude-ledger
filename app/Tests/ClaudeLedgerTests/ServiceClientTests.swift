import XCTest
@testable import ClaudeLedger

final class ServiceClientTests: XCTestCase {
    func testMissingSocketThrows() async {
        do {
            _ = try await ServiceClient(socketPath: "/tmp/cl-none-\(UUID().uuidString.prefix(6)).sock").get("/health")
            XCTFail("expected throw")
        } catch {}
    }

    func testWaitsForASlowReplyUnderHeavyLoad() async throws {
        let server = try SlowServer(delay: 7, body: #"{"ok":true}"#)
        let data = try await ServiceClient(socketPath: server.path).get("/health")
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"ok":true}"#)
    }

    func testParseRejectsNon2xx() {
        let raw = Data("HTTP/1.1 429 Too Many Requests\r\ncontent-length: 2\r\n\r\n{}".utf8)
        XCTAssertThrowsError(try ServiceClient.parse(raw))
    }

    func testParseDechunks() throws {
        let raw = Data("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n".utf8)
        XCTAssertEqual(String(decoding: try ServiceClient.parse(raw), as: UTF8.self), "abc")
    }
}
