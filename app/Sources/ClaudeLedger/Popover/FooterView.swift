import AppKit
import SwiftUI

enum PauseChoice {
    case minutes(Int)
    case forever
    case resume
}

struct FooterView: View {
    let account: PopoverPayload.Account
    let incidentCount: Int
    let isPaused: Bool
    let onIncidents: () -> Void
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
            Button(action: onIncidents) {
                Image(systemName: "exclamationmark.triangle")
                    .overlay(alignment: .topTrailing) { CountBadge(count: incidentCount) }
            }
            .buttonStyle(FooterIconStyle())
            .help("Incidents")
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
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .frame(width: 26, height: 26)
        .foregroundStyle(Theme.ink2)
        .help("Settings")
    }
}

struct AccountChip: View {
    let account: PopoverPayload.Account

    var body: some View {
        HStack(spacing: 6) {
            Text(String(account.name.prefix(1)).uppercased())
                .font(.system(size: 10, weight: .bold))
                .foregroundStyle(Theme.avatarInk)
                .frame(width: 16, height: 16)
                .background(Circle().fill(Theme.avatar))
            Text(account.name).font(Theme.sm.weight(.medium)).foregroundStyle(Theme.ink2)
            if let plan = account.plan {
                Text(plan)
                    .font(.system(size: 10, weight: .medium))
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
                .font(.system(size: 9, weight: .bold))
                .foregroundStyle(.white)
                .padding(.horizontal, 3)
                .frame(minWidth: 12, minHeight: 12)
                .background(Capsule().fill(Color.red))
                .offset(x: 7, y: -5)
        }
    }
}

struct FooterIconStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 14))
            .foregroundStyle(configuration.isPressed ? Theme.ink : Theme.ink2)
            .frame(width: 26, height: 26)
            .background(RoundedRectangle(cornerRadius: 6).fill(configuration.isPressed ? Theme.hover : .clear))
    }
}
