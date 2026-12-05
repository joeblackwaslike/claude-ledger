import SwiftUI

struct ProjectsView: View {
    let projects: PopoverPayload.Projects
    @Binding var range: PopoverModel.Range

    @State private var asPercent = false

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s2) {
            HStack {
                HStack(alignment: .firstTextBaseline, spacing: Theme.s2) {
                    Text("Projects").font(Theme.sm.weight(.semibold)).foregroundStyle(Theme.ink2)
                    Text("\(projects.active) active").font(Theme.xs).foregroundStyle(Theme.ink3)
                }
                Spacer()
                SegmentedControl(
                    options: [("6h", PopoverModel.Range.sixHours), ("Today", .today), ("Week", .week)],
                    selection: $range
                )
                SegmentedControl(options: [("#", false), ("%", true)], selection: $asPercent)
            }
            ForEach(Array(projects.rows.enumerated()), id: \.offset) { _, row in
                ProjectRowView(row: row, asPercent: asPercent)
            }
        }
    }
}

struct ProjectRowView: View {
    let row: PopoverPayload.ProjectRow
    let asPercent: Bool

    var body: some View {
        let color = Theme.projectColor(row.color)
        HStack(spacing: Theme.s2) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(row.name)
                .font(Theme.sm)
                .foregroundStyle(row.temp ? Theme.ink3 : Theme.ink)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            Sparkline(values: row.spark)
                .stroke(color, style: StrokeStyle(lineWidth: 1.4, lineJoin: .round))
                .frame(width: 92, height: 16)
            Text(Format.projectValue(tokens: row.tokens, share: row.share, asPercent: asPercent))
                .font(Theme.sm)
                .foregroundStyle(Theme.ink2)
                .frame(width: 44, alignment: .trailing)
        }
    }
}

struct Sparkline: Shape {
    let values: [Double]

    func path(in rect: CGRect) -> Path {
        var path = Path()
        guard values.count > 1 else { return path }
        let peak = max(values.max() ?? 0, 1)
        let step = rect.width / CGFloat(values.count - 1)
        for (i, v) in values.enumerated() {
            let point = CGPoint(x: step * CGFloat(i), y: rect.maxY - 1 - (rect.height - 2) * CGFloat(v / peak))
            if i == 0 { path.move(to: point) } else { path.addLine(to: point) }
        }
        return path
    }
}
