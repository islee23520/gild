import SwiftUI

@main
struct GildApp: App {
    @State private var store = GildAppStore()

    var body: some Scene {
        WindowGroup {
            RootView(store: store)
                .tint(GildTheme.emerald)
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
        }
    }
}
