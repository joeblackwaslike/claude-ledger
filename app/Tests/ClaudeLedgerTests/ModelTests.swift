import SwiftUI
import XCTest
@testable import ClaudeLedger

final class ModelTests: XCTestCase {
    private func fixture(fiveHour: Bool) -> Data {
        let five = fiveHour ? #""five_hour":{"percent":40.5,"resets_at":1790000000},"# : ""
        return Data("""
        {"as_of":"2026-12-01T12:00:00.000Z","sample_age_s":12,
         "week":{"percent":38,"resets_at":1790000000,"used_tokens":null,"remaining_tokens":null,"tokens_per_percent":1000,"tpp_label":"estimate","fit_error":null,"weighting":null,"explained_percent":null},
         \(five)
         "projection":{"percent_at_reset_6h":null,"percent_at_reset_24h":71.2},
         "today":{"allowance":3000000,"used":1200000,"left":1800000,"pace":"under"},
         "alerts":[],"unpriced_models":[],
         "quota":{"state":"ok","reason":null,"fetchedAt":"2026-12-01T11:58:00.000Z","stale":false,"fiveHour":{"usedPct":40.5,"resetsAt":1790000000},"weekly":null,"nextPollAt":"2026-12-01T12:03:00.000Z"},
         "title":{"text":"wk 62%","window":"wk","leftPct":62,"level":"normal","badge":0}}
        """.utf8)
    }

    func testDecodesStatusWithFiveHour() throws {
        let s = try JSONDecoder().decode(Status.self, from: fixture(fiveHour: true))
        XCTAssertEqual(s.fiveHour?.percent, 40.5)
        XCTAssertEqual(s.week.percent, 38)
        XCTAssertNil(s.projection.percentAtReset6h)
        XCTAssertEqual(s.quota.fiveHour?.usedPct, 40.5)
        XCTAssertEqual(s.title.window, .week)
    }

    static let liveStatus = #"""
    {"as_of":"2026-12-01T17:17:59.271Z","sample_age_s":124,"week":{"percent":30,"resets_at":1796151600,"used_tokens":332174208.01249903,"remaining_tokens":434000000,"tokens_per_percent":6200000,"tpp_label":"estimate","fit_error":0.23230000758944785,"weighting":"cost","explained_percent":53.576485163306295},"five_hour":{"percent":79,"resets_at":1796148000},"projection":{"percent_at_reset_6h":32.147697125483376,"percent_at_reset_24h":30.8859665411275},"today":{"allowance":502846866.14500004,"used":68846866.14500003,"left":434000000,"pace":"under"},"alerts":[],"unpriced_models":[],"quota":{"state":"starting","reason":null,"fetchedAt":"2026-12-01T17:15:55Z","stale":false,"fiveHour":{"usedPct":79,"resetsAt":1796148000},"weekly":{"usedPct":30,"resetsAt":1796151600},"nextPollAt":"2026-12-01T17:20:55.000Z"},"title":{"text":"5h 21%","window":"5h","leftPct":21,"level":"amber","badge":0}}
    """#

    func testDecodesTheRealServicePayload() throws {
        let s = try JSONDecoder().decode(Status.self, from: Data(Self.liveStatus.utf8))
        XCTAssertEqual(s.title.text, "5h 21%")
        XCTAssertEqual(s.title.level, .amber)
    }

    @MainActor
    func testPollsFromLaunchWithoutTheMenuBeingShown() async throws {
        let server = try SlowServer(delay: 0, body: Self.liveStatus)
        let model = Model(client: ServiceClient(socketPath: server.path), codeProvider: { nil }, pollAtLaunch: true)
        for _ in 0..<50 where model.title.text != "5h 21%" {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(model.title.text, "5h 21%")
        XCTAssertEqual(model.serviceState, .running)
    }

    func testDecodesStatusWithoutFiveHour() throws {
        let s = try JSONDecoder().decode(Status.self, from: fixture(fiveHour: false))
        XCTAssertNil(s.fiveHour)
        XCTAssertEqual(s.today.pace, "under")
        XCTAssertNil(s.quota.weekly)
    }

    func testTitleLevelMapsToColors() {
        XCTAssertEqual(Title.Level.amber.color, .orange)
        XCTAssertEqual(Title.Level.red.color, .red)
        XCTAssertEqual(Title.Level.none.color, .primary)
        XCTAssertEqual(Title.Level.normal.color, .primary)
    }

    func testServiceStateResolution() {
        XCTAssertEqual(ServiceState.resolve(reachable: true, requiresApproval: true, enabled: false), .running)
        XCTAssertEqual(ServiceState.resolve(reachable: false, requiresApproval: true, enabled: false), .requiresApproval)
        XCTAssertEqual(ServiceState.resolve(reachable: false, requiresApproval: false, enabled: true), .unreachable)
        XCTAssertEqual(ServiceState.resolve(reachable: false, requiresApproval: false, enabled: false), .notRegistered)
    }

    func testMeterAndResetText() {
        let tz = TimeZone(identifier: "America/New_York")!
        let friday3pm = 1_796_342_400.0
        XCTAssertTrue(Format.meter(percentUsed: 38, resetsAt: friday3pm, timeZone: tz).hasPrefix("62% left · resets "))
        XCTAssertEqual(Format.meter(percentUsed: 38, resetsAt: nil), "62% left")
    }

    func testResetTextFormat() {
        let tz = TimeZone(identifier: "UTC")!
        let epoch = ISO8601DateFormatter().date(from: "2026-12-04T15:00:00Z")!.timeIntervalSince1970
        XCTAssertEqual(Format.resetText(epoch, timeZone: tz), "Fri 3 PM")
        XCTAssertEqual(Format.resetText(epoch + 1800, timeZone: tz), "Fri 3:30 PM")
    }

    func testTodayText() {
        let t = Status.Today(allowance: 3_000_000, used: 1_200_000, left: nil, pace: "on")
        XCTAssertEqual(Format.today(t), "1.2M of 3.0M · on pace")
    }

    func testStateLineText() {
        let now = ISO8601DateFormatter().date(from: "2026-12-01T12:00:00Z")!
        func snap(_ state: String, stale: Bool = false) -> QuotaSnapshot {
            QuotaSnapshot(state: state, reason: nil, fetchedAt: "2026-12-01T11:48:00.000Z", stale: stale,
                          fiveHour: nil, weekly: nil, nextPollAt: "")
        }
        XCTAssertEqual(Format.stateLine(snap("ok"), now: now), "Live")
        XCTAssertEqual(Format.stateLine(snap("ok", stale: true), now: now), "Last reading 12 min ago")
        XCTAssertEqual(Format.stateLine(snap("rate-limited"), now: now), "Anthropic is limiting requests; showing last reading")
        XCTAssertEqual(Format.stateLine(snap("expired"), now: now), "Sign-in expired")
    }
}

final class TranslocationTests: XCTestCase {
    func testTranslocatedPath() {
        XCTAssertTrue(isTranslocated(bundlePath: "/private/var/folders/x/AppTranslocation/UUID/d/Claude Ledger.app"))
        XCTAssertFalse(isTranslocated(bundlePath: "/Applications/Claude Ledger.app"))
    }
}
