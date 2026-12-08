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

    func testHealthyTitleStaysATemplateInTheMenuBarTextColor() {
        XCTAssertTrue(TitleImage.render(title(.normal)).isTemplate)
        XCTAssertEqual(TitleImage.partColor(.normal), .labelColor)
        XCTAssertEqual(TitleImage.partColor(.normal, colored: false), .black)
    }

    func testNoReadingIsAPlainTemplate() {
        XCTAssertTrue(TitleImage.render(title(.none)).isTemplate)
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
        XCTAssertEqual(width, 66, accuracy: 4)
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

    func testIconsDrawInk() throws {
        let rep = try bitmap(TitleImage.render(title(.red)))
        XCTAssertTrue(hasColor(rep, .systemRed, columns: 0..<14))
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
