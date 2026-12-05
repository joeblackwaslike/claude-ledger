import WebKit
import XCTest
@testable import ClaudeLedger

private final class FakeTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    var responses: [HTTPURLResponse] = []
    var chunks: [Data] = []
    var finished = false
    var failure: Error?
    var onEnd: (() -> Void)?

    init(_ url: URL?, method: String = "GET") {
        var request = URLRequest(url: url ?? URL(string: "ledger://app/")!)
        request.httpMethod = method
        request.url = url
        self.request = request
    }

    func didReceive(_ response: URLResponse) { responses.append(response as! HTTPURLResponse) }
    func didReceive(_ data: Data) { chunks.append(data) }
    func didFinish() { finished = true; onEnd?() }
    func didFailWithError(_ error: Error) { failure = error; onEnd?() }

    var text: String { String(decoding: chunks.reduce(Data(), +), as: UTF8.self) }
}

@MainActor
final class LedgerSchemeHandlerTests: XCTestCase {
    private let root = URL(fileURLWithPath: "/tmp/cl-handler-root/web")

    private func run(_ task: FakeTask, socket: String, webRoot: URL? = nil) async -> FakeTask {
        let handler = LedgerSchemeHandler(webRoot: webRoot ?? root, client: ServiceClient(socketPath: socket))
        let done = expectation(description: "task ended")
        task.onEnd = { done.fulfill() }
        handler.webView(WKWebView(), start: task)
        await fulfillment(of: [done], timeout: 5)
        return task
    }

    private func get(_ url: String, socket: String) async -> FakeTask {
        await run(FakeTask(URL(string: url)), socket: socket)
    }

    func testPassesStatusAndContentTypeThrough() async throws {
        for status in [202, 503] {
            let server = try SlowServer(delay: 0, body: #"{"s":\#(status)}"#, status: status)
            let task = await get("ledger://app/api/startup", socket: server.path)
            XCTAssertEqual(task.responses.first?.statusCode, status)
            XCTAssertEqual(task.responses.first?.value(forHTTPHeaderField: "Content-Type"), "application/json")
            XCTAssertEqual(task.text, #"{"s":\#(status)}"#)
        }
    }

    func testForwardsTheQueryString() async throws {
        let server = try SlowServer(delay: 0, body: "{}")
        _ = await get("ledger://app/api/startup/breakdown?session=a%20b&agent=c", socket: server.path)
        XCTAssertTrue(server.received[0].hasPrefix("GET /startup/breakdown?session=a%20b&agent=c HTTP/1.1"))
    }

    func testRejectsControlCharactersInTheQuery() async throws {
        let server = try SlowServer(delay: 0, body: "{}")
        let task = await get("ledger://app/api/startup?x=%0d%0aGET%20/evil", socket: server.path)
        XCTAssertEqual(task.responses.first?.statusCode, 400)
        XCTAssertEqual(server.requests, 0)
    }

    func testAnswers405ForNonGet() async throws {
        let server = try SlowServer(delay: 0, body: "{}")
        let task = await run(FakeTask(URL(string: "ledger://app/api/startup"), method: "POST"), socket: server.path)
        XCTAssertEqual(task.responses.first?.statusCode, 405)
        XCTAssertEqual(server.requests, 0)
    }

    func testAnswers502WhenTheSocketFails() async {
        let task = await get("ledger://app/api/startup", socket: "/tmp/cl-none-\(UUID().uuidString.prefix(6)).sock")
        XCTAssertEqual(task.responses.first?.statusCode, 502)
        XCTAssertEqual(task.text, #"{"error":"service unreachable"}"#)
    }

    func testAnswers502WithADistinctBodyForAnInvalidServiceResponse() async throws {
        let server = try SlowServer(delay: 0, body: "{}", status: 0)
        let task = await get("ledger://app/api/startup?x=1", socket: server.path)
        XCTAssertEqual(task.responses.first?.statusCode, 502)
        XCTAssertEqual(task.text, #"{"error":"invalid service response"}"#)
    }

    func testAnswers404ForTraversal() async {
        let task = await get("ledger://app/api/startup%3Fx/../../y", socket: "/tmp/none.sock")
        XCTAssertEqual(task.responses.first?.statusCode, 404)
    }

    func testFailsATaskWithoutAUrl() async {
        let task = await run(FakeTask(nil), socket: "/tmp/none.sock")
        XCTAssertNotNil(task.failure)
        XCTAssertTrue(task.responses.isEmpty)
    }

    func testPassesANonJsonContentTypeThrough() async throws {
        let server = try SlowServer(delay: 0, body: "a,b", contentType: "text/csv")
        let task = await get("ledger://app/api/export", socket: server.path)
        XCTAssertEqual(task.responses.first?.value(forHTTPHeaderField: "Content-Type"), "text/csv")
        XCTAssertEqual(task.text, "a,b")
    }

    func testServesBundledFilesAndAnswers404ForMissingOnes() async throws {
        let web = FileManager.default.temporaryDirectory.appendingPathComponent("cl-handler-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: web, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: web) }
        try Data("<h1>hi</h1>".utf8).write(to: web.appendingPathComponent("index.html"))
        try Data("run()".utf8).write(to: web.appendingPathComponent("app.js"))

        let index = await run(FakeTask(URL(string: "ledger://app/")), socket: "/tmp/none.sock", webRoot: web)
        XCTAssertEqual(index.responses.first?.statusCode, 200)
        XCTAssertEqual(index.responses.first?.value(forHTTPHeaderField: "Content-Type"), "text/html")
        XCTAssertEqual(index.text, "<h1>hi</h1>")

        let script = await run(FakeTask(URL(string: "ledger://app/app.js")), socket: "/tmp/none.sock", webRoot: web)
        XCTAssertEqual(script.responses.first?.statusCode, 200)
        XCTAssertEqual(script.responses.first?.value(forHTTPHeaderField: "Content-Type"), "text/javascript")
        XCTAssertEqual(script.text, "run()")

        let missing = await run(FakeTask(URL(string: "ledger://app/nope.js")), socket: "/tmp/none.sock", webRoot: web)
        XCTAssertEqual(missing.responses.first?.statusCode, 404)
    }

    func testStopCancelsTheSocketTaskAndSuppressesItsReply() async throws {
        let server = try SlowServer(delay: 3, body: "{}")
        let handler = LedgerSchemeHandler(webRoot: root, client: ServiceClient(socketPath: server.path))
        let web = WKWebView()
        let stopped = FakeTask(URL(string: "ledger://app/api/startup"))
        handler.webView(web, start: stopped)
        XCTAssertEqual(handler.inflightCount, 1)
        while server.requests == 0 { await Task.yield() }
        handler.webView(web, stop: stopped)
        XCTAssertEqual(handler.inflightCount, 0)
        let deadline = Date().addingTimeInterval(2)
        while server.disconnects == 0, Date() < deadline { try await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertEqual(server.disconnects, 1, "the server saw the client hang up before its delayed reply")

        let later = FakeTask(URL(string: "ledger://app/api/startup"))
        let done = expectation(description: "later task ended")
        later.onEnd = { done.fulfill() }
        handler.webView(web, start: later)
        await fulfillment(of: [done], timeout: 5)

        XCTAssertEqual(later.responses.first?.statusCode, 200)
        XCTAssertTrue(stopped.responses.isEmpty)
        XCTAssertFalse(stopped.finished)
        XCTAssertEqual(handler.inflightCount, 0)
    }
}
