import AppKit

enum TitleImage {
    static func render(_ title: Title) -> NSImage {
        let colored = title.level != .none || title.badge > 0
        let font = NSFont.menuBarFont(ofSize: 0)
        let text = NSMutableAttributedString(
            string: title.text,
            attributes: [.font: font, .foregroundColor: textColor(title.level, colored: colored)]
        )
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

    static func textColor(_ level: Title.Level, colored: Bool = true) -> NSColor {
        switch level {
        case .normal: .systemGreen
        case .amber: .systemOrange
        case .red: .systemRed
        case .none: colored ? .labelColor : .black
        }
    }
}
