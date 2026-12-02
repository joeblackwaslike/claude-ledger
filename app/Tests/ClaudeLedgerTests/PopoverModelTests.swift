import XCTest
@testable import ClaudeLedger

@MainActor
final class PopoverModelTests: XCTestCase {
    private static let fixtureURL = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().appendingPathComponent("popover.json")

    private func fixtureData() throws -> Data { try Data(contentsOf: Self.fixtureURL) }

    private func variant(_ edit: (inout [String: Any]) -> Void) throws -> Data {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: fixtureData()) as? [String: Any])
        edit(&json)
        return try JSONSerialization.data(withJSONObject: json)
    }

    func testDecodesTheServiceFixture() throws {
        let p = try JSONDecoder().decode(PopoverPayload.self, from: fixtureData())
        XCTAssertEqual(p.quotaState, "ok")
        XCTAssertEqual(p.account.name, "main")
        XCTAssertEqual(p.account.plan, "max")
        XCTAssertEqual(p.incidents.open, 1)
        XCTAssertEqual(p.incidents.worst, "warning")
        XCTAssertEqual(p.insights.count, 1)
        XCTAssertEqual(p.burn.points.count, 24)
        XCTAssertNil(p.burn.delta30m)
        XCTAssertNotNil(p.burn.delta1h)
        XCTAssertEqual(p.week.label, "Week")
        XCTAssertNotNil(p.week.projectionPercent)
        XCTAssertNil(p.week.hist)
        XCTAssertEqual(p.today.hist?.count, 24)
        XCTAssertEqual(p.short.hist?.count, 20)
        XCTAssertEqual(p.projects.rows.count, 3)
        XCTAssertEqual(p.week.meta.count, 2)
        XCTAssertNil(p.pausedUntil)
        XCTAssertEqual(p.title.text, "5h 60%")
    }

    func testDecodesAShortFiveHourMeterAndMissingPlan() throws {
        let data = try variant { json in
            var account = json["account"] as? [String: Any] ?? [:]
            account["plan"] = NSNull()
            json["account"] = account
            var short = json["short"] as? [String: Any] ?? [:]
            short["label"] = "5h"
            short["allowance"] = NSNull()
            short.removeValue(forKey: "projectionPercent")
            json["short"] = short
            json["paused_until"] = "forever"
        }
        let p = try JSONDecoder().decode(PopoverPayload.self, from: data)
        XCTAssertNil(p.account.plan)
        XCTAssertEqual(p.short.label, "5h")
        XCTAssertNil(p.short.allowance)
        XCTAssertNil(p.short.projectionPercent)
        XCTAssertEqual(p.pausedUntil, "forever")
    }

    func testTokensFormatting() {
        XCTAssertEqual(Format.tokens(53_500_000), "53.5M")
        XCTAssertEqual(Format.tokens(800_000), "0.8M")
        XCTAssertEqual(Format.tokens(40_000), "<0.1M")
        XCTAssertEqual(Format.tokens(0), "0M")
    }

    func testHeaderTextIsLiveThenStale() {
        let now = Date()
        XCTAssertEqual(Format.headerText(fetchedAt: now.addingTimeInterval(-4), now: now), "Live · 4s ago")
        XCTAssertEqual(Format.headerText(fetchedAt: now.addingTimeInterval(-200), now: now), "Last update 3m ago")
        XCTAssertEqual(Format.headerText(fetchedAt: nil, now: now), "Waiting for the service")
    }

    func testRefreshStoresThePayloadAndAFailureKeepsIt() async throws {
        let body = String(decoding: try fixtureData(), as: UTF8.self)
        let server = try SlowServer(delay: 0, body: body)
        let model = PopoverModel(client: ServiceClient(socketPath: server.path))
        await model.refresh()
        let first = try XCTUnwrap(model.payload)
        let fetched = try XCTUnwrap(model.fetchedAt)

        model.client = ServiceClient(socketPath: "/tmp/cl-none-\(UUID().uuidString.prefix(6)).sock")
        await model.refresh()
        XCTAssertEqual(model.payload?.asOf, first.asOf)
        XCTAssertEqual(model.fetchedAt, fetched)
    }

    func testAnUndecodableReplyKeepsThePreviousPayload() async throws {
        let body = String(decoding: try fixtureData(), as: UTF8.self)
        let good = try SlowServer(delay: 0, body: body)
        let model = PopoverModel(client: ServiceClient(socketPath: good.path))
        await model.refresh()
        let bad = try SlowServer(delay: 0, body: #"{"nope":1}"#)
        model.client = ServiceClient(socketPath: bad.path)
        await model.refresh()
        XCTAssertNotNil(model.payload)
    }

    func testIsLiveFollowsTheStaleThreshold() {
        let now = Date()
        XCTAssertTrue(Format.isLive(fetchedAt: now.addingTimeInterval(-90), now: now))
        XCTAssertFalse(Format.isLive(fetchedAt: now.addingTimeInterval(-91), now: now))
        XCTAssertFalse(Format.isLive(fetchedAt: nil, now: now))
    }

    func testEveryServiceVerdictHasAColorEntry() {
        let verdicts = [
            "on target", "under target", "over target", "light day", "on pace", "over budget",
            "burst, week absorbs it", "over pace", "not enough data yet", "quiet right now", "running hot",
        ]
        for verdict in verdicts {
            XCTAssertNotNil(Theme.verdictColors[verdict], verdict)
        }
    }

    func testASlowOlderReplyCannotOverwriteTheLatestRange() async throws {
        let slowBody = String(decoding: try variant { $0["as_of"] = "slow" }, as: UTF8.self)
        let fastBody = String(decoding: try variant { $0["as_of"] = "fast" }, as: UTF8.self)
        let slow = try SlowServer(delay: 1, body: slowBody)
        let fast = try SlowServer(delay: 0, body: fastBody)
        let model = PopoverModel(client: ServiceClient(socketPath: slow.path))
        let first = Task { await model.refresh() }
        try await Task.sleep(nanoseconds: 200_000_000)
        model.client = ServiceClient(socketPath: fast.path)
        model.range = .week
        await first.value
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(model.payload?.asOf, "fast")
    }

    func testStartRefreshesImmediately() async throws {
        let body = String(decoding: try fixtureData(), as: UTF8.self)
        let server = try SlowServer(delay: 0, body: body)
        let model = PopoverModel(client: ServiceClient(socketPath: server.path))
        XCTAssertNil(model.payload)
        model.start()
        defer { model.stop() }
        for _ in 0..<20 where model.payload == nil {
            try await Task.sleep(nanoseconds: 50_000_000)
        }
        XCTAssertNotNil(model.payload)
        XCTAssertEqual(server.requests, 1)
    }

    func testStartWhileRunningRefreshesOnceMoreWithoutASecondLoop() async throws {
        let body = String(decoding: try fixtureData(), as: UTF8.self)
        let server = try SlowServer(delay: 0, body: body)
        let model = PopoverModel(client: ServiceClient(socketPath: server.path))
        model.refreshInterval = 0.4
        model.start()
        model.start()
        defer { model.stop() }
        try await Task.sleep(nanoseconds: 600_000_000)
        XCTAssertEqual(server.requests, 3)
    }

    func testAReplyThatArrivesAfterStopIsDiscarded() async throws {
        let body = String(decoding: try fixtureData(), as: UTF8.self)
        let server = try SlowServer(delay: 0.5, body: body)
        let model = PopoverModel(client: ServiceClient(socketPath: server.path))
        model.start()
        try await Task.sleep(nanoseconds: 150_000_000)
        model.stop()
        try await Task.sleep(nanoseconds: 900_000_000)
        XCTAssertNil(model.payload)
    }
}
