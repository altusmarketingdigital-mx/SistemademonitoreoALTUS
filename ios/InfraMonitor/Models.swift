import Foundation
import SwiftUI

// MARK: - Estado

enum Status: String, Codable, CaseIterable {
    case ok, warning, critical, unknown

    var label: String {
        switch self {
        case .ok: "OK"
        case .warning: "Atención"
        case .critical: "Crítico"
        case .unknown: "Sin datos"
        }
    }
    var color: Color {
        switch self {
        case .ok: .green
        case .warning: .orange
        case .critical: .red
        case .unknown: .gray
        }
    }
    var rank: Int {
        switch self {
        case .critical: 0
        case .warning: 1
        case .unknown: 2
        case .ok: 3
        }
    }
}

enum BillingState: String, Codable {
    case paid, due_soon, overdue, free, unknown

    var label: String {
        switch self {
        case .paid: "Al día"
        case .due_soon: "Próximo"
        case .overdue: "Vencido"
        case .free: "Gratis"
        case .unknown: "Sin dato"
        }
    }
    var color: Color {
        switch self {
        case .paid: .green
        case .due_soon: .orange
        case .overdue: .red
        case .free, .unknown: .gray
        }
    }
}

enum Providers {
    static let names: [String: String] = [
        "hostinger": "Hostinger", "vercel": "Vercel", "supabase": "Supabase",
        "neon": "Neon", "render": "Render", "http": "Chequeos HTTP", "otro": "Otro",
    ]
    static let order = ["hostinger", "vercel", "supabase", "neon", "render", "http"]
    static func name(_ id: String) -> String { names[id] ?? id.capitalized }
    static func icon(_ id: String) -> String {
        switch id {
        case "hostinger": "server.rack"
        case "vercel": "triangle.fill"
        case "supabase": "bolt.fill"
        case "neon": "cylinder.split.1x2.fill"
        case "render": "square.stack.3d.up.fill"
        case "http": "globe"
        default: "questionmark.circle"
        }
    }
}

enum Kinds {
    static func name(_ k: String) -> String {
        [
            "account": "Cuenta", "subscription": "Suscripción", "payment_method": "Método de pago",
            "vps": "VPS", "website": "Sitio", "domain": "Dominio", "project": "Proyecto",
            "service": "Servicio", "database": "Base de datos", "endpoint": "Endpoint",
        ][k] ?? k
    }
}

// MARK: - JSON genérico para `details`

enum JSONValue: Codable, Hashable {
    case string(String), number(Double), bool(Bool), array([JSONValue]), object([String: JSONValue]), null

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let v = try? c.decode(Bool.self) { self = .bool(v) }
        else if let v = try? c.decode(Double.self) { self = .number(v) }
        else if let v = try? c.decode(String.self) { self = .string(v) }
        else if let v = try? c.decode([JSONValue].self) { self = .array(v) }
        else if let v = try? c.decode([String: JSONValue].self) { self = .object(v) }
        else { self = .null }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .string(let v): try c.encode(v)
        case .number(let v): try c.encode(v)
        case .bool(let v): try c.encode(v)
        case .array(let v): try c.encode(v)
        case .object(let v): try c.encode(v)
        case .null: try c.encodeNil()
        }
    }
    var text: String {
        switch self {
        case .string(let v): v
        case .number(let v): v.formatted(.number.precision(.fractionLength(0...2)))
        case .bool(let v): v ? "Sí" : "No"
        case .array(let v): v.map(\.text).joined(separator: ", ")
        case .object(let v): v.sorted { $0.key < $1.key }.map { "\($0.key): \($0.value.text)" }.joined(separator: " · ")
        case .null: "—"
        }
    }
}

// MARK: - Modelos de la API

struct Metric: Codable, Hashable, Identifiable {
    let key: String
    let label: String
    let value: Double
    let limit: Double?
    let unit: String
    let pct: Double?
    var id: String { key }
}

struct BillingInfo: Codable, Hashable {
    let state: BillingState
    let plan: String?
    let amount: Double?
    let currency: String?
    let period: String?
    let renewsAt: String?
    let expiresAt: String?
    let autoRenew: Bool?
    let monthToDate: Double?
    let note: String?

    var dueDate: Date? { (renewsAt ?? expiresAt).flatMap(ISO.parse) }
}

struct Resource: Codable, Hashable, Identifiable {
    let id: String
    let provider: String
    let kind: String
    let name: String
    let status: Status
    let statusText: String
    let reasons: [String]
    let plan: String?
    let region: String?
    let dashboardUrl: String?
    let publicUrl: String?
    let capacity: [Metric]
    let performance: [Metric]
    let billing: BillingInfo?
    let details: [String: JSONValue]
    let checkedAt: String
    let incidents: [Incident]?
}

struct ProviderSummary: Codable, Hashable {
    let status: Status
    let counts: [String: Int]
    let total: Int
}

struct Run: Codable, Hashable {
    let provider: String
    let last_run: String
    let ok: Bool
    let errors: [String]
    let count: Int
}

struct PaymentItem: Codable, Hashable, Identifiable {
    let key: String
    let source: String
    let manualId: Int?
    let resourceId: String?
    let provider: String
    let name: String
    let plan: String?
    let amount: Double?
    let currency: String?
    let period: String?
    let dueDate: String?
    let daysLeft: Int?
    let autoRenew: Bool?
    let state: BillingState
    let monthToDate: Double?
    let note: String?
    let dashboardUrl: String?
    var id: String { key }
}

struct Summary: Codable {
    let overall: Status
    let counts: [String: Int]
    let total: Int
    let byProvider: [String: ProviderSummary]
    let attention: [Resource]
    let upcomingPayments: [PaymentItem]
    let monthlyEstimate: [String: Double]
    let openIncidents: Int
    let runs: [Run]
    let providersConfigured: [String]
    let generatedAt: String
}

struct PaymentsResponse: Codable {
    let items: [PaymentItem]
    let monthlyEstimate: [String: Double]
}

struct Incident: Codable, Hashable, Identifiable {
    let id: Int
    let resource_id: String
    let provider: String
    let name: String
    let severity: String
    let message: String
    let opened_at: String
    let resolved_at: String?
}

struct HistoryPoint: Codable, Hashable, Identifiable {
    let ts: Double
    let value: Double
    var id: Double { ts }
    var date: Date { Date(timeIntervalSince1970: ts / 1000) }
}

struct ManualPayment: Codable, Hashable {
    var id: Int?
    var provider: String
    var name: String
    var amount: Double
    var currency: String
    var period: String
    var next_due: String
    var auto_renew: Bool
    var notes: String?
}

// MARK: - Fechas y formato

enum ISO {
    private static let full: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f
    }()
    private static let basic = ISO8601DateFormatter()
    private static let day: DateFormatter = {
        let f = DateFormatter(); f.dateFormat = "yyyy-MM-dd"; f.timeZone = .current; return f
    }()
    static func parse(_ s: String) -> Date? { full.date(from: s) ?? basic.date(from: s) ?? day.date(from: s) }
    static func dayString(_ d: Date) -> String { day.string(from: d) }
}

extension String {
    var isoDate: Date? { ISO.parse(self) }
}

enum Fmt {
    static func num(_ v: Double, _ digits: Int = 1) -> String {
        v.formatted(.number.precision(.fractionLength(0...digits)))
    }
    static func money(_ v: Double?, _ currency: String?) -> String {
        guard let v else { return "—" }
        return "\(v.formatted(.number.precision(.fractionLength(2)))) \(currency ?? "")"
    }
    static func date(_ s: String?) -> String {
        guard let d = s?.isoDate else { return "—" }
        return d.formatted(.dateTime.day().month(.abbreviated).year())
    }
    static func days(_ d: Int?) -> String {
        guard let d else { return "" }
        if d < 0 { return "vencido hace \(-d) d" }
        if d == 0 { return "hoy" }
        if d == 1 { return "mañana" }
        return "en \(d) días"
    }
    static func ago(_ s: String?) -> String {
        guard let d = s?.isoDate else { return "—" }
        return d.formatted(.relative(presentation: .named))
    }
}
