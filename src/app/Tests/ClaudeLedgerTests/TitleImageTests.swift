import AppKit
import XCTest
@testable import ClaudeLedger

final class TitleImageTests: XCTestCase {
    private func title(_ level: Title.Level, badge: Int = 0) -> Title {
        Title(text: "wk 8%", window: .week, leftPct: 8, level: level, badge: badge)
    }

    func testAmberAndRedAreNotTemplates() {
        XCTAssertFalse(TitleImage.render(title(.amber)).isTemplate)
        XCTAssertFalse(TitleImage.render(title(.red)).isTemplate)
    }

    func testHealthyTitleIsGreen() {
        XCTAssertFalse(TitleImage.render(title(.normal)).isTemplate)
        XCTAssertEqual(TitleImage.textColor(.normal), .systemGreen)
    }

    func testNoReadingIsAPlainTemplate() {
        XCTAssertTrue(TitleImage.render(title(.none)).isTemplate)
    }

    func testBadgeForcesNonTemplate() {
        XCTAssertFalse(TitleImage.render(title(.normal, badge: 2)).isTemplate)
    }

    func testImageSizeFitsText() {
        let font = NSFont.menuBarFont(ofSize: 0)
        let text = NSAttributedString(string: "wk 8%", attributes: [.font: font]).size()
        let image = TitleImage.render(title(.amber))
        XCTAssertGreaterThanOrEqual(image.size.width, text.width)
        XCTAssertGreaterThanOrEqual(image.size.height, text.height)
        XCTAssertLessThan(image.size.width, text.width + 2)
        XCTAssertGreaterThan(TitleImage.render(title(.amber, badge: 3)).size.width, image.size.width)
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

    func testEachPartIsColoredByItsOwnLevel() {
        let text = TitleImage.attributedText(both, font: NSFont.menuBarFont(ofSize: 0))
        XCTAssertEqual(text.string, "wk 8% · 5h 22%")
        func color(at i: Int) -> NSColor? { text.attribute(.foregroundColor, at: i, effectiveRange: nil) as? NSColor }
        XCTAssertEqual(color(at: 0), .systemRed)
        XCTAssertEqual(color(at: text.length - 1), .systemOrange)
    }

    func testBothPartsRenderWiderThanOne() {
        let single = Title(text: "wk 8%", window: .week, leftPct: 8, level: .red, badge: 0)
        XCTAssertGreaterThan(TitleImage.render(both).size.width, TitleImage.render(single).size.width)
        XCTAssertFalse(TitleImage.render(both).isTemplate)
    }

    private func color(_ text: NSAttributedString, at i: Int) -> NSColor? {
        text.attribute(.foregroundColor, at: i, effectiveRange: nil) as? NSColor
    }

    func testSeparatorRunIsNeutral() {
        let text = TitleImage.attributedText(both, font: NSFont.menuBarFont(ofSize: 0))
        let sep = (text.string as NSString).range(of: " · ").location
        XCTAssertEqual(color(text, at: sep), .labelColor)
    }

    func testTitleWithoutSecondRendersExactlyText() {
        let single = Title(text: "wk 8%", window: .week, leftPct: 8, level: .red, badge: 0)
        let text = TitleImage.attributedText(single, font: NSFont.menuBarFont(ofSize: 0))
        XCTAssertEqual(text.string, "wk 8%")
    }

    func testNeutralPrimaryWithColoredSecondIsStillColored() {
        let odd = Title(
            text: "wk 8% · 5h 22%", window: .week, leftPct: 8, level: .none, badge: 0,
            primaryText: "wk 8%",
            second: Title.Part(window: .fiveHour, leftPct: 22, level: .amber, text: "5h 22%")
        )
        XCTAssertFalse(TitleImage.render(odd).isTemplate)
        let text = TitleImage.attributedText(odd, font: NSFont.menuBarFont(ofSize: 0))
        XCTAssertEqual(color(text, at: text.length - 1), .systemOrange)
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
