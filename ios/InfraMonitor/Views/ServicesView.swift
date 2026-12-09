import SwiftUI

struct ServicesView: View {
    @Environment(AppStore.self) private var store
    var provider: String? = nil
    @State private var query = ""
    @State private var onlyProblems = false

    private var filtered: [Resource] {
        store.resources
            .filter { provider == nil || $0.provider == provider }
            .filter { !onlyProblems || $0.status == .warning || $0.status == .critical }
            .filter { query.isEmpty || "\($0.name) \($0.kind) \($0.plan ?? "") \($0.statusText)".localizedCaseInsensitiveContains(query) }
    }
    private var groups: [ResourceGroup] {
        Dictionary(grouping: filtered, by: \.provider)
            .map { key, value in
                ResourceGroup(provider: key, items: value.sorted { a, b in
                    a.status.rank != b.status.rank ? a.status.rank < b.status.rank : a.name < b.name
                })
            }
            .sorted { (Providers.order.firstIndex(of: $0.provider) ?? 99) < (Providers.order.firstIndex(of: $1.provider) ?? 99) }
    }

    var body: some View {
        List {
            ForEach(groups) { group in
                Section {
                    ForEach(group.items) { r in
                        NavigationLink { ResourceDetailView(resourceId: r.id) } label: { ResourceRow(r: r) }
                    }
                } header: {
                    Label(Providers.name(group.provider), systemImage: Providers.icon(group.provider))
                }
            }
            if filtered.isEmpty {
                ContentUnavailableView("Sin resultados", systemImage: "magnifyingglass")
            }
        }
        .navigationTitle(provider.map(Providers.name) ?? "Servicios")
        .searchable(text: $query, prompt: "Buscar")
        .refreshable { await store.reloadAll() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Toggle(isOn: $onlyProblems) { Image(systemName: "line.3.horizontal.decrease.circle") }
                    .toggleStyle(.button)
            }
        }
    }
}

struct ResourceGroup: Identifiable {
    let provider: String
    let items: [Resource]
    var id: String { provider }
}
