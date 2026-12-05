import AppKit
import SwiftUI

enum PauseChoice {
    case minutes(Int)
    case forever
    case resume

    /// The JSON body `POST /alerts/pause` expects for this choice.
    var body: Data {
        let json: String = switch self {
        case .minutes(let minutes): "{\"minutes\":\(minutes)}"
        case .forever: "{\"forever\":true}"
        case .resume: "{\"resume\":true}"
        }
        return Data(json.utf8)
    }
}

struct FooterView: View {
    let account: PopoverPayload.Account
    let incidentCount: Int
    let isPaused: Bool
    let incidentSummary: String?
    let onDashboard: () -> Void
    let onSettings: () -> Void
    let onPause: (PauseChoice) -> Void

    private static let pauseOptions: [(String, PauseChoice)] = [
        ("15 minutes", .minutes(15)),
        ("1 hour", .minutes(60)),
        ("6 hours", .minutes(360)),
        ("1 day", .minutes(1440)),
        ("Until turned back on", .forever),
    ]

    var body: some View {
        HStack(spacing: Theme.s1) {
            AccountChip(account: account)
            Spacer(minLength: 0)
            Image(systemName: "exclamationmark.triangle")
                .font(Theme.icon)
                .foregroundStyle(Theme.ink2)
                .overlay(alignment: .topTrailing) { CountBadge(count: incidentCount) }
                .frame(width: 26, height: 26)
                .help(incidentSummary ?? "No incidents")
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(incidentCount == 1 ? "1 active alert" : "\(incidentCount) active alerts")
            Button(action: onDashboard) { Image(systemName: "rectangle.split.2x1") }
                .buttonStyle(FooterIconStyle())
                .help("Open dashboard")
                .accessibilityLabel("Open dashboard")
            gearMenu
        }
    }

    private var gearMenu: some View {
        Menu {
            Button("Settings…", action: onSettings)
            Menu("Pause alerts") {
                ForEach(Self.pauseOptions, id: \.0) { title, choice in
                    Button(title) { onPause(choice) }
                }
                if isPaused {
                    Divider()
                    Button("Resume alerts") { onPause(.resume) }
                }
            }
            Divider()
            Button("Privacy policy") { Privacy.open() }
            Button("Quit") { NSApp.terminate(nil) }
        } label: {
            Image(systemName: "gearshape")
                .overlay(alignment: .topTrailing) {
                    if isPaused { Circle().fill(Theme.warn).frame(width: 7, height: 7).offset(x: 3, y: -2) }
                }
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .frame(width: 26, height: 26)
        .foregroundStyle(Theme.ink2)
        .help(isPaused ? "Settings (alerts paused)" : "Settings")
        .accessibilityLabel(isPaused ? "Settings, alerts paused" : "Settings")
    }
}

struct AccountChip: View {
    let account: PopoverPayload.Account

    var body: some View {
        HStack(spacing: 6) {
            Text(String(account.name.prefix(1)).uppercased())
                .font(Theme.avatarInitial)
                .foregroundStyle(Theme.avatarInk)
                .frame(width: 16, height: 16)
                .background(Circle().fill(Theme.avatar))
            Text(account.name).font(Theme.sm.weight(.medium)).foregroundStyle(Theme.ink2)
            if let plan = account.plan {
                Text(Format.planName(plan))
                    .font(Theme.pill)
                    .foregroundStyle(Theme.ink3)
                    .padding(.horizontal, 6)
                    .frame(height: 15)
                    .background(Capsule().fill(Theme.track))
            }
        }
    }
}

struct CountBadge: View {
    let count: Int

    var body: some View {
        if count > 0 {
            Text("\(count)")
                .font(Theme.tiny)
                .foregroundStyle(Theme.onCrit)
                .padding(.horizontal, 3)
                .frame(minWidth: 12, minHeight: 12)
                .background(Capsule().fill(Theme.crit))
                .offset(x: 7, y: -5)
        }
    }
}

struct FooterIconStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Theme.icon)
            .foregroundStyle(configuration.isPressed ? Theme.ink : Theme.ink2)
            .frame(width: 26, height: 26)
            .background(RoundedRectangle(cornerRadius: 6).fill(configuration.isPressed ? Theme.hover : .clear))
    }
}
