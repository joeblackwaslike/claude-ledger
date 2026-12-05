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
}
