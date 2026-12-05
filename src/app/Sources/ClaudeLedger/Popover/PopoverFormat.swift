import Foundation

extension Format {
    enum DeltaTone: Equatable {
        case down
        case up
        case flat
        case none
    }

    /// A burn-rate change as `↓ 85%` or `↑ 40%`, or a dash when there is no baseline.
    static func delta(_ value: Double?) -> (text: String, tone: DeltaTone) {
        guard let value, value.isFinite else { return ("—", .none) }
        let percent = Int((abs(value) * 100).rounded())
        if percent == 0 { return ("0%", .flat) }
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
        guard share.isFinite else { return "—" }
        if share > 0, share < 0.005 { return "<1%" }
        return "\(Int((share * 100).rounded()))%"
    }

    /// The x offset that centers a tooltip on `centerX` while keeping it inside `0...containerWidth`.
    static func tooltipOrigin(centerX: Double, tipWidth: Double, containerWidth: Double) -> Double {
        max(0, min(centerX - tipWidth / 2, containerWidth - tipWidth))
    }

    /// The Alerts pause line: `Alerts on`, `Paused until 3:15 PM` (with the weekday once past today), `Paused until turned back on`, or `Paused` when the end time is unreadable.
    static func pauseText(_ pausedUntil: String?, now: Date, timeZone: TimeZone = .current) -> String {
        guard let pausedUntil else { return "Alerts on" }
        if pausedUntil == "forever" { return "Paused until turned back on" }
        guard let until = parseISO(pausedUntil) else { return "Paused" }
        guard until > now else { return "Alerts on" }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let format = calendar.isDate(until, inSameDayAs: now) ? "h:mm a" : "EEE h:mm a"
        return "Paused until \(clockFormatter(format, timeZone).string(from: until))"
    }

    /// The Settings Alerts line: the pause state, or an unknown notice when the service has never answered.
    static func alertsText(_ payload: PopoverPayload?, now: Date, timeZone: TimeZone = .current) -> String {
        guard let payload else { return "Unknown. The service isn't responding." }
        return pauseText(payload.pausedUntil, now: now, timeZone: timeZone)
    }

    /// A plan name for display: `max` becomes `Max`.
    static func planName(_ raw: String) -> String {
        raw.prefix(1).uppercased() + raw.dropFirst()
    }

    private static let formatterLock = NSLock()
    private nonisolated(unsafe) static var formatters: [String: DateFormatter] = [:]

    private static func clockFormatter(_ format: String, _ timeZone: TimeZone) -> DateFormatter {
        formatterLock.lock()
        defer { formatterLock.unlock() }
        let key = "\(format)|\(timeZone.identifier)"
        if let cached = formatters[key] { return cached }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = format
        formatters[key] = formatter
        return formatter
    }
}
