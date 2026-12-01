import SwiftUI

struct MeterView: View {
    enum Kind {
        case week
        case pace
    }

    let meter: PopoverPayload.Meter
    let kind: Kind
    let showHistogram: Bool

    private var value: String {
        kind == .week ? Format.percent(meter.percent) : Format.multiple(meter.multiple)
    }

    private var fill: Double {
        switch kind {
        case .week: (meter.percent ?? 0) / 100
        case .pace: (meter.multiple ?? 0) / 2
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                    Text(meter.label).font(Theme.sm.weight(.semibold)).foregroundStyle(Theme.ink2)
                    Text(meter.verdict).font(Theme.xs.weight(.medium)).foregroundStyle(Theme.verdict(meter.verdict))
                }
                Spacer()
                Text(value).font(Theme.lg).foregroundStyle(Theme.ink)
            }
            MeterBar(
                fill: fill,
                color: kind == .week ? Theme.week : Theme.fill,
                ghostTo: kind == .week ? meter.projectionPercent.map { $0 / 100 } : nil,
                tickAt: kind == .week ? 0.95 : 0.5,
                tickColor: kind == .week ? Theme.warn : Theme.tick
            )
            .padding(.top, Theme.s2)
            HStack {
                Text(meter.meta.first ?? "").foregroundStyle(Theme.ink2)
                Spacer()
                Text(meter.meta.last ?? "").foregroundStyle(Theme.ink3)
            }
            .font(Theme.xs)
            .padding(.top, 6)
            if showHistogram, let hist = meter.hist, !hist.isEmpty {
                Histogram(buckets: hist).padding(.top, Theme.s2)
            }
            if let note = meter.note {
                Text(note).font(Theme.sm).foregroundStyle(Theme.ink2).padding(.top, Theme.s2)
            }
        }
    }
}

struct MeterBar: View {
    let fill: Double
    let color: Color
    let ghostTo: Double?
    let tickAt: Double
    let tickColor: Color

    private static let height: CGFloat = 6
    private static let radius: CGFloat = 3

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let used = min(max(fill, 0), 1)
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: Self.radius).fill(Theme.track)
                if let ghostTo, ghostTo > used {
                    Rectangle().fill(color.opacity(0.22))
                        .frame(width: w * (min(ghostTo, 1) - used))
                        .offset(x: w * used)
                }
                RoundedRectangle(cornerRadius: Self.radius).fill(color).frame(width: w * used)
                Rectangle()
                    .fill(tickColor)
                    .frame(width: 2, height: Self.height + 6)
                    .offset(x: w * tickAt - 1)
            }
            .frame(height: Self.height)
        }
        .frame(height: Self.height)
    }
}

struct Histogram: View {
    let buckets: [PopoverPayload.HistBucket]

    private static let height: CGFloat = 14

    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "h:mm a"
        return f
    }()

    private func tip(_ b: PopoverPayload.HistBucket) -> String {
        let start = Format.parseISO(b.t0).map { Self.clock.string(from: $0) } ?? b.t0
        let end = Format.parseISO(b.t1).map { Self.clock.string(from: $0) } ?? b.t1
        return "\(start) – \(end) · \(Format.tokens(b.tokens))"
    }

    var body: some View {
        let peak = max(buckets.map(\.tokens).max() ?? 0, 1)
        HStack(alignment: .bottom, spacing: 1) {
            ForEach(Array(buckets.enumerated()), id: \.offset) { _, b in
                RoundedRectangle(cornerRadius: 1)
                    .fill(b.tokens > 0 ? Theme.fill.opacity(0.7) : Theme.track)
                    .frame(height: b.tokens > 0 ? max(1, Self.height * b.tokens / peak) : 1)
                    .frame(maxWidth: .infinity)
                    .help(tip(b))
            }
        }
        .frame(height: Self.height, alignment: .bottom)
    }
}
