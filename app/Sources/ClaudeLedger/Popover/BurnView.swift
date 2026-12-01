import Charts
import SwiftUI

struct BurnView: View {
    let burn: PopoverPayload.Burn
    @Binding var hours: Int

    @State private var hovered: Int?

    private static let height: CGFloat = 44

    private var peak: Double {
        max(burn.points.map(\.perHour).max() ?? 0, burn.targetPerHour ?? 0, 1) * 1.1
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline) {
                HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                    Text("Burn rate").font(Theme.sm.weight(.semibold)).foregroundStyle(Theme.ink2)
                    Text(burn.verdict).font(Theme.xs.weight(.medium)).foregroundStyle(Theme.verdict(burn.verdict))
                }
                Spacer()
                Text("\(Format.tokens(burn.ratePerHour))/h").font(Theme.lg).foregroundStyle(Theme.ink)
            }
            chart.padding(.top, Theme.s2)
            HStack {
                Text(burn.points.first.map { Format.clock($0.t0) } ?? "")
                Spacer()
                if let target = burn.targetPerHour { Text("target \(Format.tokens(target))/h") }
                Spacer()
                Text("now")
            }
            .font(Theme.xs)
            .foregroundStyle(Theme.ink3)
            .padding(.top, 2)
            HStack {
                deltas
                Spacer()
                SegmentedControl(options: [("6h", 6), ("24h", 24)], selection: $hours)
            }
            .padding(.top, Theme.s2)
        }
    }

    private var deltas: some View {
        HStack(spacing: 0) {
            Text("vs 30m ago ")
            delta(burn.delta30m)
            Text(" · vs 1h ago ")
            delta(burn.delta1h)
        }
        .font(Theme.xs)
        .foregroundStyle(Theme.ink3)
    }

    private func delta(_ value: Double?) -> some View {
        let d = Format.delta(value)
        let color: Color = switch d.tone {
        case .down: Theme.cool
        case .up: Theme.warn
        case .none: Theme.ink3
        }
        return Text(d.text).fontWeight(.semibold).foregroundStyle(color)
    }

    private var chart: some View {
        let last = max(burn.points.count - 1, 1)
        return Chart {
            ForEach(Array(burn.points.enumerated()), id: \.offset) { index, point in
                AreaMark(x: .value("i", index), y: .value("rate", point.perHour))
                    .foregroundStyle(Theme.fill.opacity(0.14))
                LineMark(x: .value("i", index), y: .value("rate", point.perHour))
                    .foregroundStyle(Theme.fill)
                    .lineStyle(StrokeStyle(lineWidth: 1.5, lineJoin: .round))
            }
            if let target = burn.targetPerHour {
                RuleMark(y: .value("target", target))
                    .foregroundStyle(Theme.tick.opacity(0.45))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
            }
            if let end = burn.points.last {
                PointMark(x: .value("i", last), y: .value("rate", end.perHour))
                    .foregroundStyle(Theme.fill)
                    .symbolSize(24)
            }
            if let index = hovered, burn.points.indices.contains(index) {
                RuleMark(x: .value("i", index)).foregroundStyle(Theme.ink3.opacity(0.6))
            }
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartLegend(.hidden)
        .chartXScale(domain: 0...last)
        .chartYScale(domain: 0...peak)
        .frame(height: Self.height)
        .chartOverlay { proxy in
            GeometryReader { geo in
                let plot = geo[proxy.plotAreaFrame]
                Color.clear
                    .contentShape(Rectangle())
                    .onContinuousHover { phase in
                        switch phase {
                        case let .active(location):
                            let x: Double? = proxy.value(atX: location.x - plot.minX)
                            hovered = x.map { min(max(Int($0.rounded()), 0), last) }
                        case .ended:
                            hovered = nil
                        }
                    }
                if let index = hovered, burn.points.indices.contains(index) {
                    HoverTip(
                        text: Format.burnTooltip(burn.points[index], target: burn.targetPerHour),
                        anchor: Format.tooltipAnchor(index: index, count: burn.points.count),
                        centerX: proxy.position(forX: index) ?? 0,
                        width: geo.size.width
                    )
                    .offset(y: -Self.height / 2 - Theme.s3)
                }
            }
        }
    }
}
