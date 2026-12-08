import AppKit
import XCTest
@testable import ClaudeLedger

final class TitleImageTests: XCTestCase {
    private func title(_ level: Title.Level, badge: Int = 0) -> Title {
        Title(text: "wk 8%", window: .week, leftPct: 8, level: level, badge: badge)
    }

    private func pair(week: Double, five: Double, weekLevel: Title.Level, fiveLevel: Title.Level) -> Title {
        Title(
            text: "wk \(Int(week))% · 5h \(Int(five))%", window: .week, leftPct: week, level: weekLevel, badge: 0,
            primaryText: "wk \(Int(week))%",
            second: Title.Part(window: .fiveHour, leftPct: five, level: fiveLevel, text: "5h \(Int(five))%")
        )
    }

    private func bitmap(_ image: NSImage) throws -> NSBitmapImageRep {
        let tiff = try XCTUnwrap(image.tiffRepresentation)
        return try XCTUnwrap(NSBitmapImageRep(data: tiff))
    }

    private func hasColor(_ rep: NSBitmapImageRep, _ target: NSColor, columns: Range<Int>) -> Bool {
        let want = target.usingColorSpace(.deviceRGB)!
        for x in columns {
            for y in 0..<rep.pixelsHigh {
                guard let c = rep.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB), c.alphaComponent > 0.5 else { continue }
                if abs(c.redComponent - want.redComponent) < 0.15, abs(c.greenComponent - want.greenComponent) < 0.15,
                   abs(c.blueComponent - want.blueComponent) < 0.15 { return true }
            }
        }
        return false
    }

    func testAmberAndRedAreNotTemplates() {
        XCTAssertFalse(TitleImage.render(title(.amber)).isTemplate)
        XCTAssertFalse(TitleImage.render(title(.red)).isTemplate)
    }

    func testHealthyPartIsGreenAndNotATemplate() {
        XCTAssertFalse(TitleImage.render(title(.normal)).isTemplate)
        XCTAssertEqual(TitleImage.partColor(.normal), .systemGreen)
        XCTAssertEqual(TitleImage.partColor(.amber), .systemOrange)
        XCTAssertEqual(TitleImage.partColor(.red), .systemRed)
        XCTAssertEqual(TitleImage.partColor(.none), .labelColor)
        XCTAssertEqual(TitleImage.partColor(.none, colored: false), .black)
    }

    func testNoReadingIsAPlainTemplate() {
        XCTAssertTrue(TitleImage.render(Title.placeholder).isTemplate)
        XCTAssertFalse(TitleImage.render(title(.none)).isTemplate)
    }

    func testBadgeForcesNonTemplate() {
        XCTAssertFalse(TitleImage.render(title(.normal, badge: 2)).isTemplate)
    }

    func testSegmentsFloorThePercentAndKeepOrderAndLevels() {
        let t = pair(week: 7.9, five: 55.2, weekLevel: .red, fiveLevel: .normal)
        XCTAssertEqual(TitleImage.segments(t), [
            TitleImage.Segment(window: .week, percent: 7, level: .red),
            TitleImage.Segment(window: .fiveHour, percent: 55, level: .normal),
        ])
    }

    func testRenderedWidthMatchesTheMockup() {
        let width = TitleImage.render(pair(week: 7, five: 55, weekLevel: .red, fiveLevel: .normal)).size.width
        XCTAssertEqual(width, 67, accuracy: 2)
    }

    func testNumbersAreUnpadded() {
        XCTAssertEqual(TitleImage.displayText(7), "7")
        XCTAssertEqual(TitleImage.displayText(0), "0")
        XCTAssertEqual(TitleImage.displayText(55), "55")
        XCTAssertEqual(TitleImage.displayText(TitleImage.clampedPercent(100)), "99")
        XCTAssertEqual(TitleImage.displayText(TitleImage.clampedPercent(-3)), "0")
        XCTAssertEqual(TitleImage.displayText(TitleImage.clampedPercent(.nan)), "0")
    }

    func testWeekIsFirstWhenFiveHourHasLessLeft() {
        let t = Title(
            text: "5h 7% · wk 55%", window: .fiveHour, leftPct: 7, level: .red, badge: 0,
            primaryText: "5h 7%",
            second: Title.Part(window: .week, leftPct: 55, level: .normal, text: "wk 55%")
        )
        XCTAssertEqual(TitleImage.segments(t), [
            TitleImage.Segment(window: .week, percent: 55, level: .normal),
            TitleImage.Segment(window: .fiveHour, percent: 7, level: .red),
        ])
        XCTAssertEqual(TitleImage.accessibilityLabel(t), "Week 55 percent left, 5-hour 7 percent left")
    }

    func testWeekIsFirstWhenWeekHasLessLeft() {
        let t = pair(week: 7, five: 55, weekLevel: .red, fiveLevel: .normal)
        XCTAssertEqual(TitleImage.segments(t).map(\.window), [.week, .fiveHour])
    }

    func testSingleFiveHourWindowIsUnchanged() {
        let t = Title(text: "5h 8%", window: .fiveHour, leftPct: 8, level: .red, badge: 0)
        XCTAssertEqual(TitleImage.segments(t), [TitleImage.Segment(window: .fiveHour, percent: 8, level: .red)])
        XCTAssertEqual(TitleImage.accessibilityLabel(t), "5-hour 8 percent left")
    }

    func testPercentIsFlooredAndClampedWithoutCrashing() {
        XCTAssertEqual(TitleImage.clampedPercent(55.9), 55)
        XCTAssertEqual(TitleImage.clampedPercent(100), 99)
        XCTAssertEqual(TitleImage.clampedPercent(-3), 0)
        XCTAssertEqual(TitleImage.clampedPercent(1e30), 99)
        XCTAssertEqual(TitleImage.clampedPercent(-1e30), 0)
        XCTAssertEqual(TitleImage.clampedPercent(.nan), 0)
        XCTAssertEqual(TitleImage.clampedPercent(.infinity), 0)
        let t = pair(week: 100, five: -1, weekLevel: .normal, fiveLevel: .red)
        XCTAssertEqual(TitleImage.segments(t).map(\.percent), [99, 0])
        XCTAssertEqual(TitleImage.accessibilityLabel(t), "Week 99 percent left, 5-hour 0 percent left")
    }

    func testHealthyPartDrawsGreenInk() throws {
        let rep = try bitmap(TitleImage.render(title(.normal)))
        XCTAssertTrue(hasColor(rep, .systemGreen, columns: 0..<14))
        XCTAssertTrue(hasColor(rep, .systemGreen, columns: 14..<rep.pixelsWide))
    }

    func testSinglePartIsNarrowerAndHasOneSegment() {
        let single = title(.red)
        XCTAssertEqual(TitleImage.segments(single).count, 1)
        let both = pair(week: 7, five: 55, weekLevel: .red, fiveLevel: .normal)
        XCTAssertLessThan(TitleImage.render(single).size.width, TitleImage.render(both).size.width - 25)
    }

    func testBadgeWidensTheImage() {
        XCTAssertGreaterThan(TitleImage.render(title(.amber, badge: 3)).size.width, TitleImage.render(title(.amber)).size.width)
    }

    func testEachPartIsDrawnInItsOwnLevelColor() throws {
        let t = pair(week: 7, five: 20, weekLevel: .red, fiveLevel: .amber)
        let rep = try bitmap(TitleImage.render(t))
        let mid = rep.pixelsWide / 2
        XCTAssertTrue(hasColor(rep, .systemRed, columns: 0..<mid))
        XCTAssertFalse(hasColor(rep, .systemOrange, columns: 0..<mid))
        XCTAssertTrue(hasColor(rep, .systemOrange, columns: mid..<rep.pixelsWide))
        XCTAssertFalse(hasColor(rep, .systemRed, columns: mid..<rep.pixelsWide))
    }

    private func ink(_ rep: NSBitmapImageRep, _ image: NSImage, x: CGFloat, y: CGFloat, origin: CGFloat = 0) -> Bool {
        let scale = CGFloat(rep.pixelsWide) / image.size.width
        let unit = TitleImage.iconHeight / 24
        let px = Int(floor((origin + x * unit) * scale))
        let py = Int(floor((image.size.height - (TitleImage.iconBottom + TitleImage.iconHeight - y * unit)) * scale))
        return (rep.colorAt(x: px, y: py)?.alphaComponent ?? 0) > 0.5
    }

    func testCalendarTabsSitAtTheTopLeftAndRightNotTheMiddle() throws {
        let image = TitleImage.render(title(.red))
        let rep = try rasterize(image, scale: 8)
        for y in [2.0, 5.0, 5.5] as [CGFloat] {
            XCTAssertTrue(ink(rep, image, x: 8, y: y), "x=8 y=\(y)")
            XCTAssertTrue(ink(rep, image, x: 16, y: y), "x=16 y=\(y)")
            XCTAssertFalse(ink(rep, image, x: 12, y: y), "x=12 y=\(y)")
        }
    }

    private func rasterize(_ image: NSImage, scale: CGFloat) throws -> NSBitmapImageRep {
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: Int(image.size.width * scale), pixelsHigh: Int(image.size.height * scale),
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
        ))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(origin: .zero, size: NSSize(width: rep.pixelsWide, height: rep.pixelsHigh)))
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }

    private func iconInkRows(_ window: Title.Window, scale: CGFloat) throws -> (rows: ClosedRange<Int>, expected: ClosedRange<CGFloat>) {
        let t = Title(text: "x", window: window, leftPct: 8, level: .red, badge: 0)
        let image = TitleImage.render(t)
        let rep = try rasterize(image, scale: scale)
        let columns = Int(TitleImage.iconHeight * scale)
        let rows = (0..<rep.pixelsHigh).filter { y in
            (0..<columns).contains { (rep.colorAt(x: $0, y: y)?.alphaComponent ?? 0) > 0.5 }
        }
        let unit = TitleImage.iconHeight / 24 * scale
        let top = (image.size.height - TitleImage.iconBottom - TitleImage.iconHeight) * scale
        return (try XCTUnwrap(rows.first)...XCTUnwrap(rows.last), (top + 1.5 * unit)...(top + 22.5 * unit))
    }

    func testBothIconsShareTheSameInkTopAndBottom() throws {
        let week = try iconInkRows(.week, scale: 8)
        let clock = try iconInkRows(.fiveHour, scale: 8)
        XCTAssertLessThanOrEqual(abs(week.rows.lowerBound - clock.rows.lowerBound), 1, "\(week.rows) \(clock.rows)")
        XCTAssertLessThanOrEqual(abs(week.rows.upperBound - clock.rows.upperBound), 1, "\(week.rows) \(clock.rows)")
        for icon in [week, clock] {
            XCTAssertEqual(CGFloat(icon.rows.lowerBound), icon.expected.lowerBound, accuracy: 1, "\(icon.rows) \(icon.expected)")
            XCTAssertEqual(CGFloat(icon.rows.upperBound + 1), icon.expected.upperBound, accuracy: 1, "\(icon.rows) \(icon.expected)")
        }
    }

    func testClockHandPointsDownAndRight() throws {
        let fiveHour = Title(text: "5h 8%", window: .fiveHour, leftPct: 8, level: .red, badge: 0)
        let image = TitleImage.render(fiveHour)
        let rep = try bitmap(image)
        XCTAssertTrue(ink(rep, image, x: 13.5, y: 15))
        XCTAssertFalse(ink(rep, image, x: 10, y: 9))
        XCTAssertTrue(ink(rep, image, x: 12, y: 8))
    }

    func testSignInStatesStayText() {
        for text in ["Sign in", "Sign-in expired", "…", "—"] {
            let t = Title(text: text, window: nil, leftPct: nil, level: .none, badge: 0)
            XCTAssertTrue(TitleImage.segments(t).isEmpty)
            XCTAssertEqual(TitleImage.accessibilityLabel(t), text)
            XCTAssertTrue(TitleImage.render(t).isTemplate)
        }
    }

    func testAccessibilityLabelIsSpoken() {
        let t = pair(week: 7, five: 55, weekLevel: .red, fiveLevel: .normal)
        XCTAssertEqual(TitleImage.accessibilityLabel(t), "Week 7 percent left, 5-hour 55 percent left")
        XCTAssertEqual(TitleImage.accessibilityLabel(title(.red)), "Week 8 percent left")
    }

    private let both = Title(
        text: "wk 8% · 5h 22%", window: .week, leftPct: 8, level: .red, badge: 0,
        primaryText: "wk 8%",
        second: Title.Part(window: .fiveHour, leftPct: 22, level: .amber, text: "5h 22%")
    )

    func testDecodesTheOptionalSecondPart() throws {
        let json = #"""
        {"text":"wk 8% · 5h 22%","window":"wk","leftPct":8,"level":"red","badge":0,
         "primaryText":"wk 8%","second":{"window":"5h","leftPct":22,"level":"amber","text":"5h 22%"}}
        """#
        XCTAssertEqual(try JSONDecoder().decode(Title.self, from: Data(json.utf8)), both)
        let single = #"{"text":"wk 8%","window":"wk","leftPct":8,"level":"red","badge":0}"#
        XCTAssertNil(try JSONDecoder().decode(Title.self, from: Data(single.utf8)).second)
    }

    func testMalformedSecondDecodesToNilKeepingTheRest() throws {
        let json = #"""
        {"text":"wk 8% · 5h 22%","window":"wk","leftPct":8,"level":"red","badge":1,
         "primaryText":"wk 8%","second":{"window":"1d","leftPct":22,"level":"purple","text":"x"}}
        """#
        let t = try JSONDecoder().decode(Title.self, from: Data(json.utf8))
        XCTAssertNil(t.second)
        XCTAssertEqual(t.text, "wk 8% · 5h 22%")
        XCTAssertEqual(t.level, .red)
        XCTAssertEqual(t.badge, 1)
    }

    private func assertDegradesToSingle(_ json: String, file: StaticString = #filePath, line: UInt = #line) throws {
        let t = try JSONDecoder().decode(Title.self, from: Data(json.utf8))
        XCTAssertNil(t.second, file: file, line: line)
        XCTAssertNil(t.primaryText, file: file, line: line)
        XCTAssertEqual(t.text, "wk 8% · 5h 22%", file: file, line: line)
        XCTAssertEqual(t.window, .week, file: file, line: line)
        XCTAssertEqual(t.leftPct, 8, file: file, line: line)
        XCTAssertEqual(t.level, .red, file: file, line: line)
        XCTAssertEqual(t.badge, 1, file: file, line: line)
    }

    func testSecondWithoutTextDecodesToNil() throws {
        try assertDegradesToSingle(#"""
        {"text":"wk 8% · 5h 22%","window":"wk","leftPct":8,"level":"red","badge":1,
         "primaryText":"wk 8%","second":{"window":"5h","leftPct":22,"level":"amber"}}
        """#)
    }

    func testSecondWithoutPrimaryTextDecodesToNil() throws {
        try assertDegradesToSingle(#"""
        {"text":"wk 8% · 5h 22%","window":"wk","leftPct":8,"level":"red","badge":1,
         "second":{"window":"5h","leftPct":22,"level":"amber","text":"5h 22%"}}
        """#)
    }
}
