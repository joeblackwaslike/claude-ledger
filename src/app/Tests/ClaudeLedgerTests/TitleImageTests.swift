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
        second: Title.Part(window: .fiveHour, leftPct: 22, level: .amber)
    )

    func testDecodesTheOptionalSecondPart() throws {
        let json = #"""
        {"text":"wk 8% · 5h 22%","window":"wk","leftPct":8,"level":"red","badge":0,
         "second":{"window":"5h","leftPct":22,"level":"amber"}}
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
}
