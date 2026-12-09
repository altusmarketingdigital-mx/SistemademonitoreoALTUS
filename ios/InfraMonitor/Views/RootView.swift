import SwiftUI

struct RootView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        @Bindable var store = store
        Group {
            if store.configured {
                TabView {
                    NavigationStack { SummaryView() }
                        .tabItem { Label("Resumen", systemImage: "gauge.with.dots.needle.33percent") }
                    NavigationStack { ServicesView() }
                        .tabItem { Label("Servicios", systemImage: "server.rack") }
                    NavigationStack { PaymentsView() }
                        .tabItem { Label("Pagos", systemImage: "creditcard") }
                    NavigationStack { IncidentsView() }
                        .tabItem { Label("Incidentes", systemImage: "exclamationmark.triangle") }
                        .badge(store.summary?.openIncidents ?? 0)
                    NavigationStack { SettingsView() }
                        .tabItem { Label("Ajustes", systemImage: "gear") }
                }
            } else {
                NavigationStack { SettingsView(isOnboarding: true) }
            }
        }
        .sheet(item: Binding(
            get: { store.deepLinkResourceId.map { IdentifiedString(id: $0) } },
            set: { store.deepLinkResourceId = $0?.id }
        )) { item in
            NavigationStack { ResourceDetailView(resourceId: item.id) }
        }
    }
}

struct IdentifiedString: Identifiable { let id: String }
