import SwiftUI
import WidgetKit

// MARK: - Modelo de /api/widget
struct WidgetPayload: Codable {
    struct ResourcesCount: Codable { let total, ok, warning, critical, unknown: Int }
    struct DomainsCount: Codable { let total, online, warning, downPending, downAck: Int }
    struct AlertItem: Codable, Identifiable {
        var id: String { resourceId + name }
        let kind, name, provider, status, message, resourceId: String
    }
    struct PaymentItem: Codable, Identifiable {
        var id: String { (domain ?? service) + (dueDate ?? "") }
        let dueDate: String?
        let daysLeft: Int?
        let category, provider, service: String
        let domain: String?
        let amount: Double?
        let currency: String?
        let state: String
    }

    let brand: String
    let overall: String
    let statusLabel: String
    let resources: ResourcesCount
    let domains: DomainsCount
    let pendingIncidents: Int
    let topAlerts: [AlertItem]
    let nextPayments: [PaymentItem]
    let updatedAt: String
}

// MARK: - Configuración
enum AltusWidgetConfig {
    static let baseURL = "https://monitor.systemaltus.store"
    // Copia tu token desde https://monitor.systemaltus.store -> Menú lateral -> Widget Mac
    static let widgetToken = "PEGA_AQUI_TU_WIDGET_TOKEN"
}

// MARK: - Timeline Provider
struct AltusEntry: TimelineEntry {
    let date: Date
    let data: WidgetPayload?
    let error: String?
}

struct AltusProvider: TimelineProvider {
    func placeholder(in context: Context) -> AltusEntry {
        AltusEntry(date: .now, data: nil, error: nil)
    }

    func getSnapshot(in context: Context, completion: @escaping (AltusEntry) -> Void) {
        Task { completion(await fetchEntry()) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<AltusEntry>) -> Void) {
        Task {
            let entry = await fetchEntry()
            let next = Calendar.current.date(byAdding: .minute, value: 15, to: .now) ?? .now.addingTimeInterval(900)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func fetchEntry() async -> AltusEntry {
        guard let encoded = AltusWidgetConfig.widgetToken.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed),
              let url = URL(string: "\(AltusWidgetConfig.baseURL)/api/widget?token=\(encoded)") else {
            return AltusEntry(date: .now, data: nil, error: "URL inválida")
        }
        do {
            var req = URLRequest(url: url, timeoutInterval: 12)
            req.cachePolicy = .reloadIgnoringLocalCacheData
            let (raw, resp) = try await URLSession.shared.data(for: req)
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                return AltusEntry(date: .now, data: nil, error: "Token inválido")
            }
            let decoded = try JSONDecoder().decode(WidgetPayload.self, from: raw)
            return AltusEntry(date: .now, data: decoded, error: nil)
        } catch {
            return AltusEntry(date: .now, data: nil, error: "Sin conexión")
        }
    }
}

// MARK: - Vista SwiftUI (macOS Escritorio + iOS + iPadOS)
struct AltusWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: AltusEntry

    private func color(for status: String) -> Color {
        switch status {
        case "critical", "overdue": return Color(red: 0.97, green: 0.44, blue: 0.44)
        case "warning", "due_soon": return Color(red: 0.98, green: 0.75, blue: 0.14)
        default: return Color(red: 0.20, green: 0.83, blue: 0.60)
        }
    }

    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(red: 0.04, green: 0.06, blue: 0.13), Color(red: 0.06, green: 0.11, blue: 0.25)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            if let d = entry.data {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 6) {
                        Text("ALTUS")
                            .font(.system(size: 13, weight: .heavy))
                            .tracking(1.6)
                            .foregroundStyle(.white)
                        Circle()
                            .fill(color(for: d.overall))
                            .frame(width: 7, height: 7)
                        Text(d.statusLabel)
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(color(for: d.overall))
                            .lineLimit(1)
                        Spacer()
                    }

                    HStack(spacing: 6) {
                        kpiBox(value: "\(d.domains.online)", label: "En línea", tint: color(for: "ok"))
                        kpiBox(value: "\(d.domains.downPending)", label: "Caídos", tint: d.domains.downPending > 0 ? color(for: "critical") : .gray)
                        if family != .systemSmall {
                            kpiBox(value: "\(d.pendingIncidents)", label: "Pendientes", tint: d.pendingIncidents > 0 ? color(for: "warning") : .gray)
                        }
                    }

                    if family != .systemSmall, !d.topAlerts.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("ALERTAS")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(Color(red: 0.13, green: 0.83, blue: 0.93))
                            ForEach(d.topAlerts.prefix(family == .systemLarge ? 4 : 2)) { a in
                                HStack(spacing: 5) {
                                    Circle().fill(color(for: a.status)).frame(width: 6, height: 6)
                                    Text(a.name).font(.system(size: 11, weight: .medium)).foregroundStyle(.white).lineLimit(1)
                                    Spacer()
                                    Text(a.provider).font(.system(size: 10)).foregroundStyle(.gray)
                                }
                            }
                        }
                    }

                    if family == .systemLarge, !d.nextPayments.isEmpty {
                        VStack(alignment: .leading, spacing: 3) {
                            Text("PRÓXIMOS PAGOS")
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(Color(red: 0.13, green: 0.83, blue: 0.93))
                            ForEach(d.nextPayments.prefix(3)) { p in
                                HStack(spacing: 5) {
                                    Circle().fill(color(for: p.state)).frame(width: 6, height: 6)
                                    Text(p.domain ?? p.service).font(.system(size: 11, weight: .medium)).foregroundStyle(.white).lineLimit(1)
                                    Spacer()
                                    if let dl = p.daysLeft {
                                        Text(dl < 0 ? "venc. \(-dl)d" : dl == 0 ? "hoy" : "en \(dl)d")
                                            .font(.system(size: 10))
                                            .foregroundStyle(color(for: p.state))
                                    }
                                }
                            }
                        }
                    }
                    Spacer(minLength: 0)
                }
                .padding(14)
            } else {
                VStack(spacing: 6) {
                    Text("ALTUS").font(.system(size: 14, weight: .heavy)).tracking(2).foregroundStyle(.white)
                    Text(entry.error ?? "Cargando…").font(.caption).foregroundStyle(.gray)
                }
                .padding()
            }
        }
        .widgetURL(URL(string: AltusWidgetConfig.baseURL))
    }

    private func kpiBox(value: String, label: String, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            Text(value).font(.system(size: family == .systemSmall ? 16 : 18, weight: .bold)).foregroundStyle(tint)
            Text(label).font(.system(size: 9, weight: .medium)).foregroundStyle(.gray).lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .background(Color.white.opacity(0.07), in: RoundedRectangle(cornerRadius: 9))
    }
}

@main
struct AltusMonitorWidget: Widget {
    let kind = "AltusMonitorWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: AltusProvider()) { entry in
            AltusWidgetView(entry: entry)
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("ALTUS Monitor")
        .description("Estado en tiempo real de dominios, servidores y pagos ALTUS.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
