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

    func testTooltipOriginStaysInsideTheContainerForAnyCount() {
        let (width, tip) = (308.0, 150.0)
        for index in [0, 5, 48, 90, 95] {
            let center = width / 96 * (Double(index) + 0.5)
            let origin = Format.tooltipOrigin(centerX: center, tipWidth: tip, containerWidth: width)
            XCTAssertGreaterThanOrEqual(origin, 0, "index \(index)")
            XCTAssertLessThanOrEqual(origin + tip, width, "index \(index)")
        }
        XCTAssertEqual(Format.tooltipOrigin(centerX: 154, tipWidth: 150, containerWidth: 308), 79)
        XCTAssertEqual(Format.tooltipOrigin(centerX: 2, tipWidth: 150, containerWidth: 308), 0)
        XCTAssertEqual(Format.tooltipOrigin(centerX: 306, tipWidth: 150, containerWidth: 308), 158)
        XCTAssertEqual(Format.tooltipOrigin(centerX: 10, tipWidth: 400, containerWidth: 308), 0)
    }

    func testNonFiniteValuesNeverTrap() {
        XCTAssertEqual(Format.delta(.nan).text, "—")
        XCTAssertEqual(Format.delta(.infinity).text, "—")
        XCTAssertEqual(Format.delta(-.infinity).tone, .none)
        XCTAssertEqual(Format.projectValue(tokens: 1, share: .nan, asPercent: true), "—")
        XCTAssertEqual(Format.projectValue(tokens: 1, share: .infinity, asPercent: true), "—")
        XCTAssertEqual(Format.percent(.nan), "—")
        XCTAssertEqual(Format.percent(.infinity), "—")
    }

    func testTinyDeltaIsNeutral() {
        XCTAssertEqual(Format.delta(0.002).text, "0%")
        XCTAssertEqual(Format.delta(0.002).tone, .flat)
        XCTAssertEqual(Format.delta(-0.002).tone, .flat)
    }

    func testPlanNameIsCapitalized() {
        XCTAssertEqual(Format.planName("max"), "Max")
        XCTAssertEqual(Format.planName("ultra"), "Ultra")
        XCTAssertEqual(Format.planName("Pro"), "Pro")
    }

    func testEmptyMeterMetaIsADash() {
        let empty = PopoverPayload.Meter(label: "5h", used: 0, allowance: nil, percent: nil, multiple: nil, verdict: "not enough data yet", meta: ["0M", "resets Mon 12 PM"], hist: nil, note: nil, projectionPercent: nil)
        XCTAssertEqual(MeterView.leadingMeta(empty), "—")
        let live = PopoverPayload.Meter(label: "5h", used: 5, allowance: nil, percent: nil, multiple: nil, verdict: "on pace", meta: ["5M / 9M", "x"], hist: nil, note: nil, projectionPercent: nil)
        XCTAssertEqual(MeterView.leadingMeta(live), "5M / 9M")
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
