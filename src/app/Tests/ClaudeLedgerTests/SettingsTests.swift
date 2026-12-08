import ServiceManagement
import XCTest
@testable import ClaudeLedger

@MainActor
final class SettingsTests: XCTestCase {
    private func json(_ choice: PauseChoice) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: choice.body) as? [String: Any])
    }

    func testPauseBodiesForEachMenuItem() throws {
        for minutes in [15, 60, 360, 1440] {
            let body = try json(.minutes(minutes))
            XCTAssertEqual(body as NSDictionary, ["minutes": minutes] as NSDictionary)
        }
        XCTAssertEqual(try json(.forever) as NSDictionary, ["forever": true] as NSDictionary)
        XCTAssertEqual(try json(.resume) as NSDictionary, ["resume": true] as NSDictionary)
    }

    func testAlertsLineIsUnknownWhenTheServiceNeverAnswered() throws {
        let now = Format.parseISO("2026-12-01T14:00:00.000Z")!
        XCTAssertEqual(Format.alertsText(nil, now: now), "Unknown. The service isn't responding.")
        let payload = try JSONDecoder().decode(
            PopoverPayload.self,
            from: Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("popover.json"))
        )
        XCTAssertEqual(Format.alertsText(payload, now: now), "Alerts on")
    }

    func testPauseStateText() {
        let utc = TimeZone(identifier: "UTC")!
        let now = Format.parseISO("2026-12-01T14:00:00.000Z")!
        XCTAssertEqual(Format.pauseText(nil, now: now, timeZone: utc), "Alerts on")
        XCTAssertEqual(Format.pauseText("forever", now: now, timeZone: utc), "Paused until turned back on")
        XCTAssertEqual(Format.pauseText("2026-12-01T15:15:00.000Z", now: now, timeZone: utc), "Paused until 3:15 PM")
        XCTAssertEqual(Format.pauseText("2026-12-02T15:15:00.000Z", now: now, timeZone: utc), "Paused until Wed 3:15 PM")
        XCTAssertEqual(Format.pauseText("garbage", now: now, timeZone: utc), "Paused")
        XCTAssertEqual(Format.pauseText("2026-12-01T13:00:00.000Z", now: now, timeZone: utc), "Alerts on")
    }

    func testSettingsWindowControllerIsASingletonAndLazy() {
        XCTAssertTrue(SettingsWindowController.shared === SettingsWindowController.shared)
        XCTAssertNil(SettingsWindowController.shared.window)
    }

    @MainActor
    func testTheUndoModelIsBuiltOnFirstUseNotWhenTheControllerIsCreated() {
        var built = 0
        let controller = SettingsWindowController(makeUndo: { built += 1; return nil })
        XCTAssertEqual(built, 0)
        XCTAssertNil(controller.window)
        _ = controller.settings
        _ = controller.settings
        XCTAssertEqual(built, 1)
    }

    func testSettingsWindowOpensTallEnoughToShowItsSections() {
        let poster = FakePoster(state: .authorized)
        let model = Model(client: ServiceClient(socketPath: "/nonexistent/ledger.sock"), poster: poster)
        let settings = SettingsModel(
            login: LoginProvider(status: { .notRegistered }, register: {}, unregister: {}),
            poster: poster
        )
        let window = SettingsWindowController.makeWindow(model: model, settings: settings)
        XCTAssertGreaterThan(window.contentLayoutRect.height, 300)
        XCTAssertEqual(window.contentLayoutRect.width, 460, accuracy: 1)
    }

    func testFailedPauseRefreshesAndReportsUntilNextSuccessfulRefresh() async {
        let model = Model(client: ServiceClient(socketPath: "/nonexistent/ledger.sock"))
        await model.pause(.minutes(15))
        XCTAssertEqual(model.popover.pauseError, "Couldn't pause alerts. The service didn't answer.")
    }

    func testStartAtLoginReflectsInjectedStatusAndOnlyActsOnToggle() {
        var calls: [String] = []
        var status = SMAppService.Status.notRegistered
        let model = SettingsModel(
            login: LoginProvider(
                status: { status },
                register: { calls.append("register"); status = .enabled },
                unregister: { calls.append("unregister"); status = .notRegistered }
            )
        )
        XCTAssertFalse(model.startAtLogin)
        XCTAssertEqual(calls, [])
        model.setStartAtLogin(true)
        XCTAssertTrue(model.startAtLogin)
        model.setStartAtLogin(false)
        XCTAssertFalse(model.startAtLogin)
        XCTAssertEqual(calls, ["register", "unregister"])
    }

    func testRequiresApprovalCountsAsNotEnabled() {
        let model = SettingsModel(
            login: LoginProvider(status: { .requiresApproval }, register: {}, unregister: {})
        )
        XCTAssertFalse(model.startAtLogin)
    }
}
