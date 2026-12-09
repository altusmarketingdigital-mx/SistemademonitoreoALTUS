import SwiftUI

struct IncidentsView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        let open = store.incidents.filter { $0.resolved_at == nil }
        let closed = store.incidents.filter { $0.resolved_at != nil }
        List {
            Section("Abiertos (\(open.count))") {
                if open.isEmpty { Label("Sin incidentes abiertos", systemImage: "checkmark.seal").foregroundStyle(.secondary) }
                ForEach(open) { row($0) }
            }
            if !closed.isEmpty {
                Section("Resueltos") { ForEach(closed.prefix(50)) { row($0) } }
            }
        }
        .navigationTitle("Incidentes")
        .refreshable { await store.reloadAll() }
    }

    private func row(_ i: Incident) -> some View {
        NavigationLink { ResourceDetailView(resourceId: i.resource_id) } label: {
            HStack(alignment: .top) {
                StatusDot(status: i.resolved_at != nil ? .ok : Status(rawValue: i.severity) ?? .unknown).padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    Text(i.name).font(.body.weight(.medium))
                    Text(i.message).font(.caption).foregroundStyle(.secondary).lineLimit(3)
                    Text("\(Providers.name(i.provider)) · \(Fmt.ago(i.opened_at))\(i.resolved_at != nil ? " · resuelto \(Fmt.ago(i.resolved_at))" : "")")
                        .font(.caption2).foregroundStyle(.secondary)
                }
            }
        }
    }
}
