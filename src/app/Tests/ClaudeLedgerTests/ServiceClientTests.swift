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

    func testRequestRejectsNon2xx() async throws {
        let server = try SlowServer(delay: 0, body: "{}", status: 429)
        do {
            _ = try await ServiceClient(socketPath: server.path).get("/startup")
            XCTFail("expected throw")
        } catch {
            XCTAssertTrue(String(describing: error).hasPrefix("HTTP 429"))
        }
    }

    func testParseReplyDechunks() throws {
        let raw = Data("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n0\r\n\r\n".utf8)
        XCTAssertEqual(String(decoding: try ServiceClient.parseReply(raw).body, as: UTF8.self), "abc")
    }

    func testParseReplyKeepsNon2xxStatus() throws {
        let raw = Data("HTTP/1.1 429 Too Many Requests\r\ncontent-length: 2\r\n\r\n{}".utf8)
        XCTAssertEqual(try ServiceClient.parseReply(raw).status, 429)
    }
}
