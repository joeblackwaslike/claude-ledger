import AppKit

enum TitleImage {
    static func render(_ title: Title) -> NSImage {
        let colored = title.level != .none || title.badge > 0 || title.second.map { $0.level != .none } == true
        let font = NSFont.menuBarFont(ofSize: 0)
        let text = attributedText(title, font: font, colored: colored)
        if title.badge > 0 {
            text.append(NSAttributedString(
                string: " \(title.badge)",
                attributes: [.font: font, .foregroundColor: NSColor.systemRed]
            ))
        }
        let measured = text.size()
        let size = NSSize(width: ceil(measured.width), height: ceil(measured.height))
        let image = NSImage(size: size, flipped: false) { _ in
            text.draw(at: .zero)
            return true
        }
        image.isTemplate = !colored
        return image
    }

    /// The title text with each window part in the color of its own level.
    static func attributedText(_ title: Title, font: NSFont, colored: Bool = true) -> NSMutableAttributedString {
        guard let part = title.second, let lead = title.primaryText else {
            return NSMutableAttributedString(
                string: title.text,
                attributes: [.font: font, .foregroundColor: textColor(title.level, colored: colored)]
            )
        }
        let text = NSMutableAttributedString(
            string: lead,
            attributes: [.font: font, .foregroundColor: textColor(title.level, colored: colored)]
        )
        text.append(NSAttributedString(
            string: " · ",
            attributes: [.font: font, .foregroundColor: textColor(.none, colored: colored)]
        ))
        text.append(NSAttributedString(
            string: part.text,
            attributes: [.font: font, .foregroundColor: textColor(part.level, colored: colored)]
        ))
        return text
    }

    static func textColor(_ level: Title.Level, colored: Bool = true) -> NSColor {
        switch level {
        case .normal: .systemGreen
        case .amber: .systemOrange
        case .red: .systemRed
        case .none: colored ? .labelColor : .black
        }
    }
}
