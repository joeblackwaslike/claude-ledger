import Foundation

struct PopoverPayload: Decodable, Equatable {
    struct Account: Decodable, Equatable {
        let name: String
        let plan: String?
    }

    struct Incidents: Decodable, Equatable {
        let open: Int
        let worst: String?
        let summary: String?
    }

    struct Insight: Decodable, Equatable {
        let kind: String
        let lead: String
        let body: String
        let at: String
    }

    struct BurnPoint: Decodable, Equatable {
        let t0: String
        let t1: String
        let perHour: Double
    }

    struct Burn: Decodable, Equatable {
        let points: [BurnPoint]
        let ratePerHour: Double
        let delta30m: Double?
        let delta1h: Double?
        let targetPerHour: Double?
        let verdict: String
    }

    struct HistBucket: Decodable, Equatable {
        let t0: String
        let t1: String
        let tokens: Double
    }

    struct Meter: Decodable, Equatable {
        let label: String
        let used: Double
        let allowance: Double?
        let percent: Double?
        let multiple: Double?
        let verdict: String
        let meta: [String]
        let hist: [HistBucket]?
        let note: String?
        let projectionPercent: Double?
    }

    struct ProjectRow: Decodable, Equatable {
        let name: String
        let color: Int?
        let tokens: Double
        let share: Double
        let spark: [Double]
        let temp: Bool
        let count: Int?
    }

    struct Projects: Decodable, Equatable {
        let active: Int
        let rows: [ProjectRow]
    }

    let asOf: String
    let quotaState: String
    let title: Title
    let account: Account
    let incidents: Incidents
    let insights: [Insight]
    let burn: Burn
    let week: Meter
    let today: Meter
    let short: Meter
    let projects: Projects
    let pausedUntil: String?

    enum CodingKeys: String, CodingKey {
        case asOf = "as_of"
        case quotaState = "quota_state"
        case pausedUntil = "paused_until"
        case title, account, incidents, insights, burn, week, today, short, projects
    }
}

extension Format {
    static let staleAfterSeconds: TimeInterval = 90

    /// The popover header status: `Live · 4s ago`, then `Last update 3m ago` once older than 90 seconds.
    static func headerText(fetchedAt: Date?, now: Date) -> String {
        guard let fetchedAt else { return "Waiting for the service" }
        let age = max(0, now.timeIntervalSince(fetchedAt))
        if isLive(fetchedAt: fetchedAt, now: now) { return "Live · \(Int(age))s ago" }
        return "Last update \(Int(age / 60))m ago"
    }

    static func isLive(fetchedAt: Date?, now: Date) -> Bool {
        guard let fetchedAt else { return false }
        return now.timeIntervalSince(fetchedAt) <= staleAfterSeconds
    }

    static func multiple(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return String(format: "%.1f×", value)
    }

    static func percent(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "—" }
        return "\(Int(value.rounded()))%"
    }
}

/// Fetches `/popover` on a 30 second cadence while the popover is visible and keeps the last good payload on error.
@MainActor
final class PopoverModel: ObservableObject {
    enum Range: String, CaseIterable {
        case sixHours = "6h"
        case today
        case week
    }


    @Published private(set) var payload: PopoverPayload?
    @Published private(set) var fetchedAt: Date?
    @Published var pauseError: String?
    @Published var range = Range.sixHours {
        didSet { if range != oldValue { refreshNow() } }
    }
    @Published var burnHours = 6 {
        didSet { if burnHours != oldValue { refreshNow() } }
    }

    var client: ServiceClient
    var refreshInterval: TimeInterval = 30
    private var loop: Task<Void, Never>?
    private var pending: Task<Void, Never>?

    private func refreshNow() {
        pending?.cancel()
        pending = Task { await refresh() }
    }

    init(client: ServiceClient = ServiceClient()) {
        self.client = client
    }

    /// Starts the refresh loop if it is not running and always fetches immediately, so a reopened popover never shows stale numbers.
    func start() {
        guard loop == nil else {
            refreshNow()
            return
        }
        loop = Task {
            while !Task.isCancelled {
                await refresh()
                try? await Task.sleep(nanoseconds: UInt64(refreshInterval * 1_000_000_000))
            }
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        pending?.cancel()
        pending = nil
    }

    func refresh() async {
        let (askedRange, askedBurn) = (range, burnHours)
        do {
            let data = try await client.get("/popover?range=\(askedRange.rawValue)&burn=\(askedBurn)")
            guard !Task.isCancelled, askedRange == range, askedBurn == burnHours else { return }
            payload = try JSONDecoder().decode(PopoverPayload.self, from: data)
            fetchedAt = Date()
            pauseError = nil
        } catch {
            logger.error("popover refresh failed: \(String(describing: error), privacy: .public)")
        }
    }
}
