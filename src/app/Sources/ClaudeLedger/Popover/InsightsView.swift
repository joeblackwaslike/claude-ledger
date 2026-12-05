import SwiftUI

struct InsightsView: View {
    let insights: [PopoverPayload.Insight]

    @State private var page = 0

    private var index: Int { min(page, max(insights.count - 1, 0)) }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.s1) {
            HStack {
                Text("Recent insights").font(Theme.sm.weight(.semibold)).foregroundStyle(Theme.ink2)
                Spacer()
                if insights.count > 1 { pager }
            }
            if insights.indices.contains(index) {
                let insight = insights[index]
                Text("\(Text(insight.lead).fontWeight(.semibold)) \(insight.body)")
                    .font(Theme.sm)
                    .foregroundStyle(Theme.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var pager: some View {
        HStack(spacing: Theme.s1) {
            Button { page = (index + insights.count - 1) % insights.count } label: { Image(systemName: "chevron.left") }
                .accessibilityLabel("Previous insight")
            Text("\(index + 1) / \(insights.count)").font(Theme.xs)
            Button { page = (index + 1) % insights.count } label: { Image(systemName: "chevron.right") }
                .accessibilityLabel("Next insight")
        }
        .buttonStyle(.plain)
        .font(Theme.xs.weight(.semibold))
        .foregroundStyle(Theme.ink3)
    }
}
