import SwiftUI

extension Color {
    init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

/// Popover design tokens, converted once from the oklch values in `cp3-popover.html`.
enum Theme {
    static let bg = Color(hex: 0x16181F)
    static let ink = Color(hex: 0xEAEBEF)
    static let ink2 = Color(hex: 0xA1A4AC)
    static let ink3 = Color(hex: 0x72747C)
    static let rule = Color(hex: 0x2B2E35)
    static let track = Color(hex: 0x2B2E36)
    static let fill = Color(hex: 0x6AA7F4)
    static let week = Color(hex: 0x56D298)
    static let ok = week
    static let cool = fill
    static let warn = Color(hex: 0xF1BF4E)
    static let tick = Color(hex: 0xF5F5F5)
    static let tooltip = Color(hex: 0x08090D)
    static let hover = Color(hex: 0x2F333D)
    static let avatar = Color(hex: 0x339C6D)
    static let avatarInk = Color(hex: 0x0A140F)

    static let width: CGFloat = 340
    static let radius: CGFloat = 12
    static let s1: CGFloat = 4
    static let s2: CGFloat = 8
    static let s3: CGFloat = 12
    static let s4: CGFloat = 16

    static let xs = Font.system(size: 11).monospacedDigit()
    static let sm = Font.system(size: 12).monospacedDigit()
    static let md = Font.system(size: 13).monospacedDigit()
    static let lg = Font.system(size: 20, weight: .semibold).monospacedDigit()

    static let crit = Color.red
    static let onCrit = Color.white

    static let tiny = Font.system(size: 9, weight: .bold)
    static let pill = Font.system(size: 10, weight: .medium)
    static let avatarInitial = Font.system(size: 10, weight: .bold)
    static let icon = Font.system(size: 14)

    static let verdictColors: [String: Color] = [
        "on target": ok,
        "on pace": ok,
        "under target": cool,
        "light day": cool,
        "quiet right now": cool,
        "over target": warn,
        "over budget": warn,
        "running hot": warn,
        "over pace": warn,
        "burst, week absorbs it": ink3,
        "not enough data yet": ink3,
    ]

    static let projectColors = [0xD4599B, 0x7DA127, 0xA072E6, 0xC3773E, 0x13A5B2, 0x6B6CD0].map { Color(hex: UInt32($0)) }

    /// Project dot and sparkline color for a palette index; `nil` or out of range is gray.
    static func projectColor(_ index: Int?) -> Color {
        guard let index, projectColors.indices.contains(index) else { return ink3 }
        return projectColors[index]
    }

    /// Quiet verdict color: green when on target, blue when light, amber when over, gray otherwise.
    static func verdict(_ text: String) -> Color {
        verdictColors[text] ?? ink3
    }
}

struct SegmentedControl<Value: Hashable>: View {
    let options: [(label: String, value: Value)]
    @Binding var selection: Value

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                Text(option.label)
                    .font(Theme.xs.weight(.medium))
                    .foregroundStyle(option.value == selection ? Theme.ink : Theme.ink3)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 2)
                    .background(option.value == selection ? Theme.hover : .clear, in: RoundedRectangle(cornerRadius: 4))
                    .contentShape(Rectangle())
                    .onTapGesture { selection = option.value }
            }
        }
        .padding(1)
        .background(Theme.track, in: RoundedRectangle(cornerRadius: 5))
    }
}

struct HoverTip: View {
    let text: String
    let centerX: CGFloat
    let width: CGFloat

    @State private var tipWidth: CGFloat = 0

    var body: some View {
        Text(text)
            .font(Theme.xs)
            .foregroundStyle(Theme.ink)
            .fixedSize()
            .padding(.horizontal, Theme.s2)
            .padding(.vertical, 3)
            .background(Theme.tooltip, in: RoundedRectangle(cornerRadius: 4))
            .overlay(RoundedRectangle(cornerRadius: 4).stroke(Theme.rule, lineWidth: 1))
            .background(GeometryReader { geo in
                Color.clear.onAppear { tipWidth = geo.size.width }.onChange(of: geo.size.width) { tipWidth = $0 }
            })
            .opacity(tipWidth > 0 ? 1 : 0)
            .offset(x: Format.tooltipOrigin(centerX: centerX, tipWidth: tipWidth, containerWidth: width))
            .frame(width: width, alignment: .leading)
            .allowsHitTesting(false)
    }
}

struct PopoverSection<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Theme.rule.frame(height: 1)
            content.padding(.horizontal, Theme.s4).padding(.vertical, Theme.s3)
        }
    }
}
