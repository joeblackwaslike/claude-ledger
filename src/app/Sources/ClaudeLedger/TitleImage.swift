import AppKit

enum TitleImage {
    /// One icon-and-number part of the title: a window, its whole percent left and its level.
    struct Segment: Equatable {
        let window: Title.Window
        let percent: Int
        let level: Title.Level
    }

    static let iconHeight: CGFloat = 14
    static let iconBaselineOffset: CGFloat = -2.5
    static let fontSize: CGFloat = 13
    private static let lucideSide: CGFloat = 24
    private static let lucideStroke: CGFloat = 2

    /// The icon parts of a title in fixed order, week first and 5-hour second, or empty when the title is plain text.
    static func segments(_ title: Title) -> [Segment] {
        guard let window = title.window, let left = title.leftPct else { return [] }
        let lead = Segment(window: window, percent: clampedPercent(left), level: title.level)
        guard let second = title.second else { return [lead] }
        let parts = [lead, Segment(window: second.window, percent: clampedPercent(second.leftPct), level: second.level)]
        return parts.sorted { $0.window == .week && $1.window != .week }
    }

    /// The spoken form of the title, for example "Week 7 percent left, 5-hour 55 percent left".
    static func accessibilityLabel(_ title: Title) -> String {
        let parts = segments(title)
        guard !parts.isEmpty else { return title.text }
        return parts.map { "\(spokenName($0.window)) \($0.percent) percent left" }.joined(separator: ", ")
    }

    /// The display form of a clamped percent: the plain integer, never zero-padded.
    static func displayText(_ percent: Int) -> String {
        String(percent)
    }

    /// A percent left floored and clamped to 0...99; a value that is not finite counts as 0.
    static func clampedPercent(_ value: Double) -> Int {
        value.isFinite ? Int(min(99, max(0, value.rounded(.down)))) : 0
    }

    /// Healthy, amber and red parts keep their color; unknown parts follow the menu bar text color.
    static func partColor(_ level: Title.Level, colored: Bool = true) -> NSColor {
        switch level {
        case .normal: .systemGreen
        case .amber: .systemOrange
        case .red: .systemRed
        case .none: colored ? .labelColor : .black
        }
    }

    static var iconBottom: CGFloat { -numberFont.descender + iconBaselineOffset }

    static func render(_ title: Title) -> NSImage {
        let parts = segments(title)
        let colored = title.badge > 0 || !parts.isEmpty || title.level != .none
        let font = parts.isEmpty ? NSFont.menuBarFont(ofSize: 0) : numberFont
        let runs = parts.isEmpty ? [textRun(title.text, font: font, color: partColor(title.level, colored: colored))] : []
        let badge = title.badge > 0
            ? NSAttributedString(string: " \(title.badge)", attributes: [.font: font, .foregroundColor: NSColor.systemRed])
            : nil

        let space = NSAttributedString(string: " ", attributes: [.font: font]).size().width
        let gap = space * 2
        let numbers = parts.map { number($0, font: font, colored: colored) }
        var width: CGFloat = 0
        for (index, text) in numbers.enumerated() {
            width += (index > 0 ? gap : 0) + iconHeight + space + text.size().width
        }
        for run in runs { width += run.size().width }
        if let badge { width += badge.size().width }

        let lineHeight = ceil(font.ascender - font.descender + font.leading)
        let height = max(lineHeight, ceil(iconBottom + iconHeight))
        let image = NSImage(size: NSSize(width: ceil(width), height: height), flipped: false) { _ in
            var x: CGFloat = 0
            for (index, part) in parts.enumerated() {
                if index > 0 { x += gap }
                let color = partColor(part.level, colored: colored)
                draw(icon: part.window, at: NSPoint(x: x, y: iconBottom), color: color)
                x += iconHeight + space
                numbers[index].draw(at: NSPoint(x: x, y: 0))
                x += numbers[index].size().width
            }
            for run in runs {
                run.draw(at: .zero)
                x += run.size().width
            }
            badge?.draw(at: NSPoint(x: x, y: 0))
            return true
        }
        image.isTemplate = !colored
        return image
    }

    private static var numberFont: NSFont {
        NSFont.monospacedDigitSystemFont(ofSize: fontSize, weight: .medium)
    }

    private static func spokenName(_ window: Title.Window) -> String {
        window == .week ? "Week" : "5-hour"
    }

    private static func number(_ part: Segment, font: NSFont, colored: Bool) -> NSAttributedString {
        textRun(displayText(part.percent), font: font, color: partColor(part.level, colored: colored))
    }

    private static func textRun(_ string: String, font: NSFont, color: NSColor) -> NSAttributedString {
        NSAttributedString(string: string, attributes: [.font: font, .foregroundColor: color])
    }

    private static func draw(icon window: Title.Window, at origin: NSPoint, color: NSColor) {
        let scale = iconHeight / lucideSide
        var flip = AffineTransform(translationByX: origin.x, byY: origin.y + iconHeight)
        flip.scale(x: scale, y: -scale)
        color.setStroke()
        color.setFill()
        let shapes = window == .week ? calendarDays() : clock5()
        let align = inkAlignment(window)
        for path in shapes.strokes {
            path.transform(using: align)
            path.transform(using: flip)
            path.lineWidth = lucideStroke * scale
            path.lineCapStyle = .round
            path.lineJoinStyle = .round
            path.stroke()
        }
        for dot in shapes.dots {
            let center = flip.transform(align.transform(dot))
            let radius = lucideStroke * scale / 2
            NSBezierPath(ovalIn: NSRect(x: center.x - radius, y: center.y - radius, width: radius * 2, height: radius * 2)).fill()
        }
    }

    private static func inkAlignment(_ window: Title.Window) -> AffineTransform {
        if window == .week { return AffineTransform(translationByX: 0, byY: 0.5) }
        let shrink: CGFloat = 21 / 22
        var transform = AffineTransform(translationByX: 12, byY: 12)
        transform.scale(shrink)
        transform.translate(x: -12, y: -12)
        return transform
    }

    private static func line(_ points: NSPoint...) -> NSBezierPath {
        let path = NSBezierPath()
        path.move(to: points[0])
        for point in points.dropFirst() { path.line(to: point) }
        return path
    }

    private static func calendarDays() -> (strokes: [NSBezierPath], dots: [NSPoint]) {
        let strokes = [
            line(NSPoint(x: 8, y: 2), NSPoint(x: 8, y: 5)),
            line(NSPoint(x: 16, y: 2), NSPoint(x: 16, y: 5)),
            NSBezierPath(roundedRect: NSRect(x: 3, y: 3, width: 18, height: 18), xRadius: 2, yRadius: 2),
            line(NSPoint(x: 3, y: 9), NSPoint(x: 21, y: 9)),
        ]
        let dots = [8, 12, 16].flatMap { x in [13, 17].map { NSPoint(x: x, y: $0) } }
        return (strokes, dots)
    }

    private static func clock5() -> (strokes: [NSBezierPath], dots: [NSPoint]) {
        let strokes = [
            NSBezierPath(ovalIn: NSRect(x: 2, y: 2, width: 20, height: 20)),
            line(NSPoint(x: 12, y: 6), NSPoint(x: 12, y: 12), NSPoint(x: 14, y: 16)),
        ]
        return (strokes, [])
    }
}
