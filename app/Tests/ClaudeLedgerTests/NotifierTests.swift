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
        XCTAssertNil(settings.notifications)
        await settings.refreshNotifications()
        XCTAssertEqual(settings.notifications, .denied)
    }

    func testPresentationShowsBannerSoundAndListWhileFrontmost() {
        let options = NotificationPresenter.presentationOptions
        XCTAssertTrue(options.contains(.banner))
        XCTAssertTrue(options.contains(.sound))
        XCTAssertTrue(options.contains(.list))
    }

    func testAPendingPermissionPromptNeverBlocksTheNextStatusRefresh() async throws {
        let live = ModelTests.liveStatus
        let combined = "{\"items\":[{\"id\":9,\"ts\":\"t\",\"kind\":\"pace\",\"title\":\"Claude Ledger: spending fast\",\"body\":\"b\"}]," + live.dropFirst()
        let server = try SlowServer(delay: 0, body: combined)
        let poster = HangingPoster()
        let model = Model(client: ServiceClient(socketPath: server.path), codeProvider: { nil }, poster: poster)
        await model.tick()
        XCTAssertEqual(model.title.text, "5h 21%")
        model.title = .placeholder
        await model.tick()
        XCTAssertEqual(model.title.text, "5h 21%")
        try await Task.sleep(nanoseconds: 300_000_000)
        let notificationFetches = server.received.filter { $0.hasPrefix("GET /notifications") }
        XCTAssertEqual(notificationFetches.count, 1)
        XCTAssertEqual(poster.requests, 1)
    }
}

final class HangingPoster: NotificationPosting, @unchecked Sendable {
    private(set) var requests = 0
    func authorization() async -> Authorization { .notDetermined }
    func requestAuthorization() async -> Bool {
        requests += 1
        try? await Task.sleep(nanoseconds: 3_600_000_000_000)
        return false
    }
    func post(id: String, title: String, body: String) async {}
}
