import Foundation

extension Format {
    enum DeltaTone: Equatable {
        case down
        case up
        case none
    }

    enum TipAnchor: Equatable {
        case leading
        case center
        case trailing
    }

    static let tipEdgeBars = 4

    /// A burn-rate change as `↓ 85%` or `↑ 40%`, or a dash when there is no baseline.
    static func delta(_ value: Double?) -> (text: String, tone: DeltaTone) {
        guard let value else { return ("—", .none) }
        let percent = Int((abs(value) * 100).rounded())
        return (value < 0 ? "↓ \(percent)%" : "↑ \(percent)%", value < 0 ? .down : .up)
    }

    /// A clock span such as `9:00 – 9:15 AM`, keeping both meridiems only when they differ.
    static func clockSpan(_ t0: String, _ t1: String, timeZone: TimeZone = .current) -> String {
        guard let start = parseISO(t0), let end = parseISO(t1) else { return "\(t0) – \(t1)" }
        let time = clockFormatter("h:mm", timeZone)
        let meridiem = clockFormatter("a", timeZone)
        let (startMeridiem, endMeridiem) = (meridiem.string(from: start), meridiem.string(from: end))
        let startText = time.string(from: start)
        let endText = time.string(from: end)
        if startMeridiem == endMeridiem { return "\(startText) – \(endText) \(endMeridiem)" }
        return "\(startText) \(startMeridiem) – \(endText) \(endMeridiem)"
    }

    /// A single clock time such as `9:00 AM`.
    static func clock(_ iso: String, timeZone: TimeZone = .current) -> String {
        guard let date = parseISO(iso) else { return iso }
        return clockFormatter("h:mm a", timeZone).string(from: date)
    }

    /// The burn chart hover text: `9:00 – 9:15 AM · 12.7M/h · 2.9× target`.
    static func burnTooltip(_ point: PopoverPayload.BurnPoint, target: Double?, timeZone: TimeZone = .current) -> String {
        var parts = [clockSpan(point.t0, point.t1, timeZone: timeZone), "\(tokens(point.perHour))/h"]
        if let target, target > 0 { parts.append(multiple(point.perHour / target) + " target") }
        return parts.joined(separator: " · ")
    }

    /// The histogram hover text: `12:00 – 1:00 AM · 0.4M`.
    static func bucketTooltip(_ bucket: PopoverPayload.HistBucket, timeZone: TimeZone = .current) -> String {
        "\(clockSpan(bucket.t0, bucket.t1, timeZone: timeZone)) · \(tokens(bucket.tokens))"
    }

    /// A project's value: tokens like `53.5M`, or a share like `73%` and `<1%`.
    static func projectValue(tokens value: Double, share: Double, asPercent: Bool) -> String {
        guard asPercent else { return tokens(value) }
        if share > 0, share < 0.005 { return "<1%" }
        return "\(Int((share * 100).rounded()))%"
    }

    /// Keeps a tooltip inside the popover: left-anchored over the first bars, right-anchored over the last.
    static func tooltipAnchor(index: Int, count: Int) -> TipAnchor {
        if index < tipEdgeBars { return .leading }
        if index >= count - tipEdgeBars { return .trailing }
        return .center
    }

    private static func clockFormatter(_ format: String, _ timeZone: TimeZone) -> DateFormatter {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = format
        return formatter
    }
}
