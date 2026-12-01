import SwiftUI

@main
struct ClaudeLedgerApp: App {
    @StateObject private var model = Model()

    var body: some Scene {
        MenuBarExtra {
            MenuContent(model: model)
        } label: {
            TitleLabel(title: model.title)
                .task { model.startPolling() }
        }
        .menuBarExtraStyle(.menu)
    }
}

struct TitleLabel: View {
    let title: Title

    var body: some View {
        Image(nsImage: TitleImage.render(title))
    }
}
