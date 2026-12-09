import SwiftUI

struct SummaryView: View {
    @Environment(AppStore.self) private var store

    var body: some View {
        List {
            if let err = store.error {
                Section { ErrorBanner(message: err) }.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            }
            if let s = store.summary {
                Section {
                    HStack(spacing: 14) {
                        Image(systemName: s.overall == .ok ? "checkmark.seal.fill" : s.overall == .critical ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                            .font(.system(size: 34)).foregroundStyle(s.overall.color)
                        VStack(alignment: .leading) {
                            Text(s.overall == .ok ? "Todo en orden" : s.overall == .critical ? "Hay problemas críticos" : "Hay puntos por revisar")
                                .font(.headline)
                            Text("\(s.total) recursos · actualizado \(Fmt.ago(s.generatedAt))")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .padding(.vertical, 4)

                    LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 10) {
                        ForEach([Status.ok, .warning, .critical, .unknown], id: \.self) { st in
                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) { StatusDot(status: st, size: 8); Text(st.label).font(.caption).foregroundStyle(.secondary) }
                                Text("\(s.counts[st.rawValue] ?? 0)").font(.title2.bold()).monospacedDigit()
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(10)
                            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
                        }
                    }
                }

                Section("Proveedores") {
                    ForEach(Providers.order.filter { s.byProvider[$0] != nil || s.providersConfigured.contains($0) }, id: \.self) { id in
                        let p = s.byProvider[id]
                        NavigationLink {
                            ServicesView(provider: id)
                        } label: {
                            HStack {
                                Image(systemName: Providers.icon(id)).frame(width: 24).foregroundStyle(.secondary)
                                Text(Providers.name(id))
                                Spacer()
                                if let c = p?.counts {
                                    if let w = c["warning"], w > 0 { Pill(text: "\(w)", color: .orange) }
                                    if let k = c["critical"], k > 0 { Pill(text: "\(k)", color: .red) }
                                }
                                Text("\(p?.total ?? 0)").foregroundStyle(.secondary).monospacedDigit()
                                StatusDot(status: p?.status ?? .unknown)
                            }
                        }
                    }
                }

                Section("Requiere atención") {
                    if s.attention.isEmpty {
                        Label("Sin pendientes", systemImage: "sparkles").foregroundStyle(.secondary)
                    }
                    ForEach(s.attention) { r in
                        NavigationLink { ResourceDetailView(resourceId: r.id) } label: {
                            HStack(alignment: .top) {
                                StatusDot(status: r.status).padding(.top, 5)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(r.name).font(.body.weight(.medium))
                                    Text("\(Providers.name(r.provider)) · \(r.reasons.joined(separator: " · "))")
                                        .font(.caption).foregroundStyle(.secondary).lineLimit(2)
                                }
                            }
                        }
                    }
                }

                Section {
                    if s.upcomingPayments.isEmpty {
                        Text("Sin cobros en los próximos 30 días").foregroundStyle(.secondary)
                    }
                    ForEach(s.upcomingPayments) { PaymentRow(p: $0) }
                } header: {
                    Text("Próximos pagos (30 días)")
                } footer: {
                    if !s.monthlyEstimate.isEmpty {
                        Text("Gasto recurrente estimado: " + s.monthlyEstimate.map { "\(Fmt.money($0.value, $0.key))/mes" }.joined(separator: " + "))
                    }
                }

                Section("Integraciones") {
                    ForEach(s.runs, id: \.provider) { run in
                        HStack {
                            Image(systemName: run.ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                                .foregroundStyle(run.ok ? .green : .orange)
                            Text(Providers.name(run.provider))
                            Spacer()
                            Text("\(run.count) · \(Fmt.ago(run.last_run))").font(.caption).foregroundStyle(.secondary)
                        }
                        if !run.ok {
                            Text(run.errors.joined(separator: "\n")).font(.caption2).foregroundStyle(.orange)
                        }
                    }
                }
            } else if store.isLoading {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle("Infra Monitor")
        .refreshable { await store.reloadAll() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { Task { await store.forceRefresh() } } label: {
                    if store.isLoading { ProgressView() } else { Image(systemName: "arrow.clockwise") }
                }
            }
        }
    }
}
