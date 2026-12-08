import SwiftUI

@main
struct ClaudeLedgerApp: App {
    @StateObject private var model = Model(pollAtLaunch: true)

    init() {
        NotificationPresenter.install()
        ChangeStore.reconcileAtLaunch()
    }

    var body: some Scene {
        MenuBarExtra {
            PopoverView(model: model)
        } label: {
            TitleLabel(title: model.title)
        }
        .menuBarExtraStyle(.window)
    }
}

struct TitleLabel: View {
    let title: Title

    var body: some View {
        Image(nsImage: TitleImage.render(title))
            .accessibilityLabel(TitleImage.accessibilityLabel(title))
    }
}
