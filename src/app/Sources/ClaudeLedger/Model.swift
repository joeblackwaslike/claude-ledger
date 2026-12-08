import Foundation
import SwiftUI
import os

let logger = Logger(subsystem: LoginItems.bundleID, category: "app")

enum ServiceState: Equatable {
    case running
    case notRegistered
    case requiresApproval
    case unreachable

    static func resolve(reachable: Bool, requiresApproval: Bool, enabled: Bool) -> ServiceState {
        if reachable { return .running }
        if requiresApproval { return .requiresApproval }
        return enabled ? .unreachable : .notRegistered
    }
}

struct Title: Decodable, Equatable {
    enum Level: String, Decodable {
        case normal, amber, red, none
    }

    enum Window: String, Decodable {
        case fiveHour = "5h"
        case week = "wk"
    }

    struct Part: Decodable, Equatable {
        let window: Window
        let leftPct: Double
        let level: Level
        let text: String
    }

    let text: String
    let window: Window?
    let leftPct: Double?
    let level: Level
    let badge: Int
    let primaryText: String?
    let second: Part?

    init(
        text: String, window: Window?, leftPct: Double?, level: Level, badge: Int,
        primaryText: String? = nil, second: Part? = nil
    ) {
        self.text = text
        self.window = window
        self.leftPct = leftPct
        self.level = level
        self.badge = badge
        self.primaryText = primaryText
        self.second = second
    }

    private enum CodingKeys: String, CodingKey {
        case text, window, leftPct, level, badge, primaryText, second
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        window = try c.decodeIfPresent(Window.self, forKey: .window)
        leftPct = try c.decodeIfPresent(Double.self, forKey: .leftPct)
        level = try c.decode(Level.self, forKey: .level)
        badge = try c.decode(Int.self, forKey: .badge)
        let part = try? c.decodeIfPresent(Part.self, forKey: .second)
        let lead = try? c.decodeIfPresent(String.self, forKey: .primaryText)
        if let part, let lead {
            second = part
            primaryText = lead
        } else {
            second = nil
            primaryText = nil
        }
    }

    static let placeholder = Title(text: "…", window: nil, leftPct: nil, level: .none, badge: 0)
    static let offline = Title(text: "—", window: nil, leftPct: nil, level: .none, badge: 0)
}

extension Title.Level {
    var color: Color {
        switch self {
        case .normal: .green
        case .amber: .orange
        case .red: .red
        case .none: .primary
        }
    }
}

struct QuotaWindow: Decodable, Equatable {
    let usedPct: Double
    let resetsAt: Double
}

struct QuotaSnapshot: Decodable, Equatable {
    let state: String
    let reason: String?
    let fetchedAt: String?
    let stale: Bool
    let fiveHour: QuotaWindow?
    let weekly: QuotaWindow?
    let nextPollAt: String
}

struct Status: Decodable, Equatable {
    struct Week: Decodable, Equatable {
        let percent: Double?
        let resetsAt: Double?

        enum CodingKeys: String, CodingKey {
            case percent
            case resetsAt = "resets_at"
        }
    }

    struct FiveHour: Decodable, Equatable {
        let percent: Double
        let resetsAt: Double?

        enum CodingKeys: String, CodingKey {
            case percent
            case resetsAt = "resets_at"
        }
    }

    struct Projection: Decodable, Equatable {
        let percentAtReset6h: Double?
        let percentAtReset24h: Double?

        enum CodingKeys: String, CodingKey {
            case percentAtReset6h = "percent_at_reset_6h"
            case percentAtReset24h = "percent_at_reset_24h"
        }
    }

    struct Today: Decodable, Equatable {
        let allowance: Double?
        let used: Double
        let left: Double?
        let pace: String
    }

    let asOf: String
    let sampleAgeS: Double?
    let week: Week
    let fiveHour: FiveHour?
    let projection: Projection
    let today: Today
    let quota: QuotaSnapshot
    let title: Title

    enum CodingKeys: String, CodingKey {
        case asOf = "as_of"
        case sampleAgeS = "sample_age_s"
        case week
        case fiveHour = "five_hour"
        case projection, today, quota, title
    }
}

enum Format {
    static func stateLine(_ quota: QuotaSnapshot?, now: Date) -> String {
        guard let quota else { return "Waiting for the service" }
        switch quota.state {
        case "expired": return "Sign-in expired"
        case "no-credentials": return "Not signed in"
        case "rate-limited": return "Anthropic is limiting requests; showing last reading"
        case "starting": return "Starting…"
        case "ok": return quota.stale ? "Last reading \(minutesAgo(quota.fetchedAt, now: now)) min ago" : "Live"
        default: return "Quota unavailable"
        }
    }

    static func minutesAgo(_ iso: String?, now: Date) -> Int {
        guard let iso, let at = parseISO(iso) else { return 0 }
        return max(0, Int(now.timeIntervalSince(at) / 60))
    }

    static func parseISO(_ iso: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    static func meter(percentUsed: Double, resetsAt: Double?, timeZone: TimeZone = .current) -> String {
        let left = Int((100 - percentUsed).clamped(to: 0...100).rounded(.down))
        guard let resetsAt else { return "\(left)% left" }
        return "\(left)% left · resets \(resetText(resetsAt, timeZone: timeZone))"
    }

    static func resetText(_ epochSeconds: Double, timeZone: TimeZone = .current) -> String {
        let date = Date(timeIntervalSince1970: epochSeconds)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let onTheHour = calendar.component(.minute, from: date) == 0
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = onTheHour ? "EEE h a" : "EEE h:mm a"
        return formatter.string(from: date)
    }

    /// Formats a token count in millions: `53.5M`, `0.8M` or `<0.1M`.
    static func tokens(_ value: Double) -> String {
        guard value > 0 else { return "0M" }
        let millions = value / 1_000_000
        if millions < 0.1 { return "<0.1M" }
        return String(format: millions >= 100 ? "%.0fM" : "%.1fM", millions)
    }

    static func today(_ t: Status.Today) -> String {
        let usage = t.allowance.map { "\(tokens(t.used)) of \(tokens($0))" } ?? "\(tokens(t.used)) used"
        switch t.pace {
        case "under": return "\(usage) · under pace"
        case "on": return "\(usage) · on pace"
        case "over": return "\(usage) · over pace"
        default: return usage
        }
    }
}

extension Comparable {
    func clamped(to range: ClosedRange<Self>) -> Self {
        min(max(self, range.lowerBound), range.upperBound)
    }
}

@MainActor
final class Model: ObservableObject {
    @Published var title = Title.placeholder
    @Published var quota: QuotaSnapshot?
    @Published var status: Status?
    @Published var serviceState = ServiceState.unreachable
    @Published var registerLines: [String] = []

    let client: ServiceClient
    let signIn = SignIn()
    let popover: PopoverModel

    private let poster: NotificationPosting

    init(
        client: ServiceClient = ServiceClient(),
        poster: NotificationPosting = SystemNotificationPoster(),
        pollAtLaunch: Bool = false
    ) {
        self.client = client
        self.poster = poster
        self.popover = PopoverModel(client: client)
        signIn.onComplete = { [weak self] ok in
            guard ok else { return }
            Task { await self?.refreshAfterSignIn() }
        }
        if pollAtLaunch { startPolling() }
    }

    private var polling = false

    func startPolling() {
        guard !polling else { return }
        polling = true
        Task {
            while true {
                await tick()
                try? await Task.sleep(nanoseconds: 30_000_000_000)
            }
        }
    }

    /// One poll step: refreshes the status, then starts notification delivery without waiting for it.
    func tick() async {
        await refresh()
        startDelivery()
    }

    private var delivering = false

    private func startDelivery() {
        guard !delivering else { return }
        delivering = true
        Task {
            await deliverNotifications()
            delivering = false
        }
    }

    func refresh() async {
        do {
            let data = try await client.get("/status")
            let decoded = try JSONDecoder().decode(Status.self, from: data)
            status = decoded
            quota = decoded.quota
            title = decoded.title
            serviceState = .running
        } catch is DecodingError {
            status = nil
            quota = nil
            title = .offline
            serviceState = .running
            logger.error("status decode failed")
        } catch {
            status = nil
            quota = nil
            title = .offline
            serviceState = LoginItems.serviceState(reachable: false)
            logger.error("status request failed: \(String(describing: error), privacy: .public)")
        }
    }

    private var posted = Set<Int>()

    /// Posts the service's pending alert notifications and acknowledges the ones that are done.
    /// Done means posted, already posted on an earlier tick whose ack failed, or notifications are denied. Nothing is acked while permission is still undecided.
    func deliverNotifications() async {
        let data: Data
        do {
            data = try await client.get("/notifications")
        } catch {
            return
        }
        let pending: PendingNotifications
        do {
            pending = try JSONDecoder().decode(PendingNotifications.self, from: data)
        } catch {
            logger.error("notifications decode failed: \(String(describing: error), privacy: .public)")
            return
        }
        posted.formIntersection(pending.items.map(\.id))
        guard !pending.items.isEmpty else { return }
        var authorization = await poster.authorization()
        if authorization == .notDetermined {
            _ = await poster.requestAuthorization()
            authorization = await poster.authorization()
        }
        let done: [Int]
        switch authorization {
        case .notDetermined:
            return
        case .denied:
            done = pending.items.map(\.id)
        case .authorized:
            done = await postAll(pending.items)
        }
        guard !done.isEmpty else { return }
        struct Ack: Encodable { let ids: [Int] }
        guard let ack = try? JSONEncoder().encode(Ack(ids: done)) else { return }
        do {
            _ = try await client.post("/notifications/ack", json: ack)
            posted.subtract(done)
        } catch {
            logger.error("notification ack failed: \(String(describing: error), privacy: .public)")
        }
    }

    private func postAll(_ items: [PendingNotification]) async -> [Int] {
        var done: [Int] = []
        for item in items {
            if posted.contains(item.id) {
                done.append(item.id)
            } else if await poster.post(id: "claude-ledger-\(item.id)", title: item.title, body: item.body) {
                posted.insert(item.id)
                done.append(item.id)
            }
        }
        return done
    }

    func refreshAfterSignIn() async {
        _ = try? await client.post("/quota/refresh", json: Data("{}".utf8))
        await refresh()
    }

    func pause(_ choice: PauseChoice) async {
        do {
            _ = try await client.post("/alerts/pause", json: choice.body)
            await popover.refresh()
        } catch {
            logger.error("pause request failed: \(String(describing: error), privacy: .public)")
            await popover.refresh()
            popover.pauseError = "Couldn't pause alerts. The service didn't answer."
        }
    }

    @discardableResult
    func register(bundlePath: String = Bundle.main.bundlePath) -> Bool {
        guard !isTranslocated(bundlePath: bundlePath) else {
            logger.error("register refused from translocated path")
            return false
        }
        registerLines = LoginItems.register()
        registerLines.forEach { logger.notice("smappservice \($0, privacy: .public)") }
        Task { await refresh() }
        return true
    }
}
