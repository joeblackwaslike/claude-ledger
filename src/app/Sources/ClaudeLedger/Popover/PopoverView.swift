import AppKit
import SwiftUI

struct PopoverView: View {
    @ObservedObject var model: Model
    @ObservedObject var popover: PopoverModel
    @AppStorage("showHistograms") private var showHistograms = true

    init(model: Model) {
        self.model = model
        _popover = ObservedObject(wrappedValue: model.popover)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            header
            if let incidents = popover.payload?.incidents, incidents.open > 0 {
                IncidentBanner(incidents: incidents)
            }
            let notice = NoticeView(model: model)
            if notice.isVisible {
                PopoverSection { notice }
            }
            if let payload = popover.payload {
                if !payload.insights.isEmpty {
                    PopoverSection { InsightsView(insights: payload.insights) }
                }
                PopoverSection { BurnView(burn: payload.burn, hours: $popover.burnHours) }
                PopoverSection { MeterView(meter: payload.week, kind: .week, showHistogram: false) }
                PopoverSection { MeterView(meter: payload.today, kind: .pace, showHistogram: showHistograms) }
                PopoverSection { MeterView(meter: payload.short, kind: .pace, showHistogram: showHistograms) }
                PopoverSection { ProjectsView(projects: payload.projects, range: $popover.range) }
            }
            if let error = popover.pauseError {
                Text(error)
                    .font(Theme.sm)
                    .foregroundStyle(Theme.warn)
                    .padding(.horizontal, Theme.s4)
                    .padding(.vertical, Theme.s1)
            }
            PopoverSection { footer }
        }
        .frame(width: Theme.width)
        .background(Theme.bg)
        .foregroundStyle(Theme.ink)
        .font(Theme.md)
        .preferredColorScheme(.dark)
        .background(KeyWindowObserver(onKey: { popover.start() }, onResign: { popover.stop() }))
        .onAppear { popover.start() }
        .onDisappear { popover.stop() }
    }

    private var header: some View {
        HStack {
            Text("Quota Ledger").font(Theme.md.weight(.semibold))
            Spacer()
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let text = Format.headerText(fetchedAt: popover.fetchedAt, now: context.date)
                HStack(spacing: 6) {
                    Circle().fill(Format.isLive(fetchedAt: popover.fetchedAt, now: context.date) ? Theme.ok : Theme.ink3).frame(width: 6, height: 6)
                    Text(text)
                }
                .font(Theme.xs)
                .foregroundStyle(Theme.ink3)
            }
        }
        .padding(.horizontal, Theme.s4)
        .padding(.top, Theme.s3)
        .padding(.bottom, Theme.s2)
    }

    private var footer: some View {
        FooterView(
            account: popover.payload?.account ?? .init(name: "—", plan: nil),
            incidentCount: popover.payload?.incidents.open ?? 0,
            isPaused: popover.payload?.pausedUntil != nil,
            incidentSummary: popover.payload?.incidents.summary,
            onDashboard: { DashboardWindowController.shared.show() },
            onSettings: { SettingsWindowController.shared.show(model: model) },
            onPause: { choice in Task { await model.pause(choice) } }
        )
    }
}

struct IncidentBanner: View {
    let incidents: PopoverPayload.Incidents

    var body: some View {
        let color = incidents.worst == "critical" ? Theme.crit : Theme.warn
        Text(incidents.summary ?? "\(incidents.open) active")
            .font(Theme.sm.weight(.medium))
            .foregroundStyle(color)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, Theme.s4)
            .padding(.vertical, Theme.s2)
            .background(color.opacity(0.12))
    }
}

/// Reports when the hosting window becomes or stops being key, because a `.window` MenuBarExtra does not reliably fire `onAppear` on every open.
struct KeyWindowObserver: NSViewRepresentable {
    let onKey: () -> Void
    let onResign: () -> Void

    func makeNSView(context: Context) -> KeyReportingView {
        let view = KeyReportingView()
        view.onKey = onKey
        view.onResign = onResign
        return view
    }

    func updateNSView(_ view: KeyReportingView, context: Context) {
        view.onKey = onKey
        view.onResign = onResign
    }
}

final class KeyReportingView: NSView {
    var onKey: () -> Void = {}
    var onResign: () -> Void = {}
    private var tokens: [NSObjectProtocol] = []

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        removeObservers()
        guard let window else { return }
        let center = NotificationCenter.default
        tokens = [
            center.addObserver(forName: NSWindow.didBecomeKeyNotification, object: window, queue: .main) { [weak self] _ in
                self?.onKey()
            },
            center.addObserver(forName: NSWindow.didResignKeyNotification, object: window, queue: .main) { [weak self] _ in
                self?.onResign()
            },
        ]
        if window.isKeyWindow { onKey() }
    }

    private func removeObservers() {
        tokens.forEach(NotificationCenter.default.removeObserver)
        tokens = []
    }

    deinit { removeObservers() }
}
