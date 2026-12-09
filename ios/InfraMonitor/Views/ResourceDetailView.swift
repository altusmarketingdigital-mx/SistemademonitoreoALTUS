import SwiftUI
import Charts

struct ResourceDetailView: View {
    let resourceId: String
    @State private var resource: Resource?
    @State private var history: [String: [HistoryPoint]] = [:]
    @State private var hours = 24
    @State private var error: String?

    var body: some View {
        List {
            if let error { ErrorBanner(message: error).listRowBackground(Color.clear) }
            if let r = resource {
                Section {
                    HStack {
                        Pill(text: "\(r.status.label) · \(r.statusText)", color: r.status.color)
                        Spacer()
                        Text("Revisado \(Fmt.ago(r.checkedAt))").font(.caption).foregroundStyle(.secondary)
                    }
                    ForEach(r.reasons, id: \.self) { reason in
                        Label(reason, systemImage: "exclamationmark.circle").foregroundStyle(r.status.color).font(.callout)
                    }
                } header: {
                    Text("\(Providers.name(r.provider)) · \(Kinds.name(r.kind))")
                }

                let metrics = r.performance + r.capacity
                if !metrics.isEmpty {
                    Section {
                        Picker("Rango", selection: $hours) {
                            Text("24 h").tag(24); Text("7 días").tag(168); Text("30 días").tag(720)
                        }
                        .pickerStyle(.segmented)
                        ForEach(metrics) { m in
                            VStack(alignment: .leading, spacing: 6) {
                                if m.limit != nil { MetricBar(metric: m) } else { MetricValue(metric: m) }
                                let pts = history[m.key] ?? []
                                if pts.count > 1 {
                                    Chart(pts) { p in
                                        AreaMark(x: .value("Hora", p.date), y: .value(m.label, p.value))
                                            .foregroundStyle(.tint.opacity(0.15))
                                        LineMark(x: .value("Hora", p.date), y: .value(m.label, p.value))
                                        if m.pct != nil {
                                            RuleMark(y: .value("Umbral", 80)).foregroundStyle(.orange.opacity(0.6))
                                                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                                        }
                                    }
                                    .chartYScale(domain: m.pct != nil ? 0...100 : 0...(max(pts.map(\.value).max() ?? 1, 1) * 1.1))
                                    .frame(height: 90)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                    } header: { Text("Capacidad y rendimiento") }
                }

                if let b = r.billing {
                    Section("Facturación") {
                        LabeledContent("Estado") { Pill(text: b.state.label, color: b.state.color) }
                        if let plan = b.plan ?? r.plan { LabeledContent("Plan", value: plan) }
                        if let a = b.amount { LabeledContent("Monto", value: Fmt.money(a, b.currency)) }
                        if let p = b.period { LabeledContent("Periodo", value: p) }
                        if let m = b.monthToDate { LabeledContent("Gasto del mes", value: Fmt.money(m, b.currency)) }
                        if let d = b.renewsAt { LabeledContent("Renueva", value: Fmt.date(d)) }
                        if let d = b.expiresAt { LabeledContent("Vence", value: Fmt.date(d)) }
                        if let ar = b.autoRenew { LabeledContent("Renovación", value: ar ? "Automática" : "Manual") }
                        if let n = b.note { Text(n).font(.footnote).foregroundStyle(.secondary) }
                    }
                }

                Section("Detalles") {
                    if let p = r.plan { LabeledContent("Plan", value: p) }
                    if let reg = r.region { LabeledContent("Región", value: reg) }
                    ForEach(r.details.keys.sorted(), id: \.self) { k in
                        LabeledContent(k) { Text(r.details[k]?.text ?? "—").multilineTextAlignment(.trailing).textSelection(.enabled) }
                    }
                    if let u = r.dashboardUrl, let url = URL(string: u) {
                        Link(destination: url) { Label("Abrir en \(Providers.name(r.provider))", systemImage: "arrow.up.right.square") }
                    }
                    if let u = r.publicUrl, let url = URL(string: u) {
                        Link(destination: url) { Label(u, systemImage: "globe") }
                    }
                }

                if let inc = r.incidents, !inc.isEmpty {
                    Section("Historial de incidentes") {
                        ForEach(inc) { i in
                            VStack(alignment: .leading, spacing: 2) {
                                Text(i.message).font(.callout)
                                Text("\(Fmt.date(i.opened_at))\(i.resolved_at != nil ? " → \(Fmt.date(i.resolved_at))" : " · abierto")")
                                    .font(.caption).foregroundStyle(i.resolved_at == nil ? .red : .secondary)
                            }
                        }
                    }
                }
            } else if error == nil {
                ProgressView().frame(maxWidth: .infinity)
            }
        }
        .navigationTitle(resource?.name ?? "Detalle")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: hours) { await load() }
        .refreshable { await load() }
    }

    private func load() async {
        let api = APIClient.current
        do {
            let r = try await api.resource(resourceId)
            resource = r
            var h: [String: [HistoryPoint]] = [:]
            try await withThrowingTaskGroup(of: (String, [HistoryPoint]).self) { group in
                for m in r.performance + r.capacity {
                    group.addTask { (m.key, try await api.history(resourceId, key: m.key, hours: hours)) }
                }
                for try await (k, pts) in group { h[k] = pts }
            }
            history = h
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }
}
