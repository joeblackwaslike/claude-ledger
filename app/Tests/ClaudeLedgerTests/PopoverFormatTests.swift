import SwiftUI
import XCTest
@testable import ClaudeLedger

@MainActor
final class PopoverFormatTests: XCTestCase {
    private let utc = TimeZone(identifier: "UTC")!

    func testDeltaTextAndTone() {
        XCTAssertEqual(Format.delta(-0.85).text, "↓ 85%")
        XCTAssertEqual(Format.delta(-0.85).tone, .down)
        XCTAssertEqual(Format.delta(0.4).text, "↑ 40%")
        XCTAssertEqual(Format.delta(0.4).tone, .up)
        XCTAssertEqual(Format.delta(nil).text, "—")
        XCTAssertEqual(Format.delta(nil).tone, .none)
    }

    func testBurnTooltipShowsRateAndMultipleOfTarget() {
        let point = PopoverPayload.BurnPoint(t0: "2026-11-13T09:00:00.000Z", t1: "2026-11-13T09:15:00.000Z", perHour: 12_700_000)
        XCTAssertEqual(
            Format.burnTooltip(point, target: 4_400_000, timeZone: utc),
            "9:00 – 9:15 AM · 12.7M/h · 2.9× target"
        )
        XCTAssertEqual(Format.burnTooltip(point, target: nil, timeZone: utc), "9:00 – 9:15 AM · 12.7M/h")
    }

    func testBucketTooltipKeepsBothMeridiemsWhenTheyDiffer() {
        let wrap = PopoverPayload.HistBucket(t0: "2026-11-13T11:00:00.000Z", t1: "2026-11-13T12:00:00.000Z", tokens: 400_000)
        XCTAssertEqual(Format.bucketTooltip(wrap, timeZone: utc), "11:00 AM – 12:00 PM · 0.4M")
        let early = PopoverPayload.HistBucket(t0: "2026-11-13T00:00:00.000Z", t1: "2026-11-13T01:00:00.000Z", tokens: 400_000)
        XCTAssertEqual(Format.bucketTooltip(early, timeZone: utc), "12:00 – 1:00 AM · 0.4M")
    }

    func testProjectValueInTokensAndPercent() {
        XCTAssertEqual(Format.projectValue(tokens: 53_500_000, share: 0.73, asPercent: false), "53.5M")
        XCTAssertEqual(Format.projectValue(tokens: 53_500_000, share: 0.73, asPercent: true), "73%")
        XCTAssertEqual(Format.projectValue(tokens: 200_000, share: 0.004, asPercent: true), "<1%")
        XCTAssertEqual(Format.projectValue(tokens: 0, share: 0, asPercent: true), "0%")
    }

    func testTooltipAnchorByBarIndex() {
        XCTAssertEqual(Format.tooltipAnchor(index: 0, count: 24), .leading)
        XCTAssertEqual(Format.tooltipAnchor(index: 10, count: 24), .center)
        XCTAssertEqual(Format.tooltipAnchor(index: 23, count: 24), .trailing)
        XCTAssertEqual(Format.tooltipAnchor(index: 3, count: 24), .leading)
        XCTAssertEqual(Format.tooltipAnchor(index: 20, count: 24), .trailing)
    }

    func testProjectColorsFallBackToGray() {
        XCTAssertEqual(Theme.projectColor(nil), Theme.ink3)
        XCTAssertEqual(Theme.projectColor(0), Color(hex: 0xD4599B))
        XCTAssertEqual(Theme.projectColor(5), Color(hex: 0x6B6CD0))
        XCTAssertEqual(Theme.projectColor(6), Theme.ink3)
    }

    func testRendersPopoverSnapshot() async throws {
        guard let dir = ProcessInfo.processInfo.environment["CL_SNAPSHOT_DIR"] else {
            throw XCTSkip("set CL_SNAPSHOT_DIR to render")
        }
        let fixture = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("popover.json")
        let server = try SlowServer(delay: 0, body: String(contentsOf: fixture, encoding: .utf8))
        let model = Model(client: ServiceClient(socketPath: server.path))
        await model.popover.refresh()
        XCTAssertNotNil(model.popover.payload)
        let renderer = ImageRenderer(content: PopoverView(model: model))
        renderer.scale = 2
        let image = try XCTUnwrap(renderer.nsImage)
        let tiff = try XCTUnwrap(image.tiffRepresentation)
        let png = try XCTUnwrap(NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]))
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("popover.png"))
    }
}
