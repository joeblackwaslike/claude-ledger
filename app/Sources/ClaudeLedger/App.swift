import SwiftUI

@main
struct ClaudeLedgerApp: App {
    @StateObject private var model = Model(pollAtLaunch: true)

    var body: some Scene {
        MenuBarExtra {
            PopoverView(model: model)
        } label: {
            TitleLabel(title: model.title)
        }
        .menuBarExtraStyle(.window)

        Window("Claude Ledger Settings", id: SettingsView.windowID) {
            SettingsView(model: model)
        }
        .windowResizability(.contentSize)
    }
}

struct TitleLabel: View {
    let title: Title

    var body: some View {
        Image(nsImage: TitleImage.render(title))
    }
}
