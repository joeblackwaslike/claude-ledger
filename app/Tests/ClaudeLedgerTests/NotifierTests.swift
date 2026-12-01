import XCTest
@testable import ClaudeLedger

final class FakePoster: NotificationPosting, @unchecked Sendable {
    var state: Authorization
    let grants: Bool
    private(set) var posted: [(id: String, title: String, body: String)] = []
    private(set) var requests = 0

    init(state: Authorization, grants: Bool = true) {
        self.state = state
        self.grants = grants
    }

    func authorization() async -> Authorization { state }

    func requestAuthorization() async -> Bool {
        requests += 1
        state = grants ? .authorized : .denied
        return grants
    }

    func post(id: String, title: String, body: String) async {
        posted.append((id, title, body))
    }
}

@MainActor
final class NotifierTests: XCTestCase {
    private let body = #"""
    {"items":[
     {"id":4,"ts":"2026-12-01T12:00:00.000Z","kind":"pace","title":"Claude Ledger: spending fast","body":"You're using about 3× your daily budget."},
     {"id":5,"ts":"2026-12-01T12:01:00.000Z","kind":"five_hour","title":"Claude Ledger: 5 hour limit close","body":"You've used 83% of the 5 hour window."}
    ]}
    """#

    private func model(_ server: SlowServer, _ poster: FakePoster) -> Model {
        Model(client: ServiceClient(socketPath: server.path), codeProvider: { nil }, poster: poster)
    }

    func testOneTickPostsBothItemsAndAcksBothIds() async throws {
        let server = try SlowServer(delay: 0, body: body)
        let poster = FakePoster(state: .notDetermined)
        await model(server, poster).deliverNotifications()
        XCTAssertEqual(poster.requests, 1)
        XCTAssertEqual(poster.posted.map(\.title), ["Claude Ledger: spending fast", "Claude Ledger: 5 hour limit close"])
        XCTAssertEqual(poster.posted.map(\.id).count, Set(poster.posted.map(\.id)).count)
        let ack = try XCTUnwrap(server.received.last)
        XCTAssertTrue(ack.hasPrefix("POST /notifications/ack"))
        XCTAssertTrue(ack.hasSuffix(#"{"ids":[4,5]}"#))
    }

    func testAlreadyAuthorizedDoesNotAskAgain() async throws {
        let server = try SlowServer(delay: 0, body: body)
        let poster = FakePoster(state: .authorized)
        await model(server, poster).deliverNotifications()
        XCTAssertEqual(poster.requests, 0)
        XCTAssertEqual(poster.posted.count, 2)
    }

    func testDeniedAuthorizationPostsNothingAndStillAcks() async throws {
        let server = try SlowServer(delay: 0, body: body)
        let poster = FakePoster(state: .denied)
        await model(server, poster).deliverNotifications()
        XCTAssertEqual(poster.requests, 0)
        XCTAssertTrue(poster.posted.isEmpty)
        XCTAssertTrue(try XCTUnwrap(server.received.last).hasSuffix(#"{"ids":[4,5]}"#))
    }

    func testDecliningThePromptPostsNothingAndStillAcks() async throws {
        let server = try SlowServer(delay: 0, body: body)
        let poster = FakePoster(state: .notDetermined, grants: false)
        await model(server, poster).deliverNotifications()
        XCTAssertEqual(poster.requests, 1)
        XCTAssertTrue(poster.posted.isEmpty)
        XCTAssertEqual(server.received.count, 2)
    }

    func testNoItemsMeansNoPromptAndNoAck() async throws {
        let server = try SlowServer(delay: 0, body: #"{"items":[]}"#)
        let poster = FakePoster(state: .notDetermined)
        await model(server, poster).deliverNotifications()
        XCTAssertEqual(poster.requests, 0)
        XCTAssertEqual(server.received.count, 1)
    }

    func testUnreachableServiceDoesNothingAndDoesNotCrash() async {
        let poster = FakePoster(state: .notDetermined)
        let model = Model(client: ServiceClient(socketPath: "/nonexistent/ledger.sock"), codeProvider: { nil }, poster: poster)
        await model.deliverNotifications()
        XCTAssertEqual(poster.requests, 0)
        XCTAssertTrue(poster.posted.isEmpty)
    }

    func testPermissionRowText() {
        XCTAssertEqual(Authorization.authorized.settingsText, "On")
        XCTAssertEqual(Authorization.denied.settingsText, "Off in System Settings")
        XCTAssertEqual(Authorization.notDetermined.settingsText, "Not asked yet")
    }

    func testSettingsModelReadsThePermissionFromThePoster() async {
        let settings = SettingsModel(
            login: LoginProvider(status: { .notRegistered }, register: {}, unregister: {}),
            poster: FakePoster(state: .denied)
        )
        XCTAssertEqual(settings.notifications, .notDetermined)
        await settings.refreshNotifications()
        XCTAssertEqual(settings.notifications, .denied)
    }
}
