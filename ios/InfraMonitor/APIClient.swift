import Foundation
import Security

enum APIError: LocalizedError {
    case notConfigured, unauthorized, http(Int), transport(String)
    var errorDescription: String? {
        switch self {
        case .notConfigured: "Configura la URL del servidor y el token en Ajustes."
        case .unauthorized: "Token inválido."
        case .http(let c): "El servidor respondió \(c)."
        case .transport(let m): m
        }
    }
}

/// Guarda el token en el llavero de iOS.
enum Keychain {
    private static let service = "InfraMonitor"
    static func get(_ key: String) -> String? {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: key, kSecReturnData as String: true]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    static func set(_ key: String, _ value: String) {
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: key]
        SecItemDelete(q as CFDictionary)
        var add = q
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(add as CFDictionary, nil)
    }
}

struct APIClient {
    var baseURL: String
    var token: String

    static var current: APIClient {
        APIClient(baseURL: UserDefaults.standard.string(forKey: "serverURL") ?? "", token: Keychain.get("apiToken") ?? "")
    }
    var isConfigured: Bool { !baseURL.isEmpty && !token.isEmpty }

    private func request(_ path: String, method: String = "GET", body: Encodable? = nil) async throws -> Data {
        guard isConfigured, let url = URL(string: baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path) else {
            throw APIError.notConfigured
        }
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try JSONEncoder().encode(body)
        }
        do {
            let (data, res) = try await URLSession.shared.data(for: req)
            let code = (res as? HTTPURLResponse)?.statusCode ?? 0
            if code == 401 { throw APIError.unauthorized }
            guard (200..<300).contains(code) else { throw APIError.http(code) }
            return data
        } catch let e as APIError {
            throw e
        } catch {
            throw APIError.transport(error.localizedDescription)
        }
    }

    private func get<T: Decodable>(_ path: String) async throws -> T {
        try JSONDecoder().decode(T.self, from: try await request(path))
    }

    func summary() async throws -> Summary { try await get("/api/summary") }
    func resources() async throws -> [Resource] { try await get("/api/resources") }
    func resource(_ id: String) async throws -> Resource { try await get("/api/resources/\(id.urlEscaped)") }
    func history(_ id: String, key: String, hours: Int) async throws -> [HistoryPoint] {
        try await get("/api/resources/\(id.urlEscaped)/history?key=\(key.urlEscaped)&hours=\(hours)")
    }
    func payments() async throws -> PaymentsResponse { try await get("/api/payments") }
    func manualPayments() async throws -> [ManualPayment] { try await get("/api/manual-payments") }
    func incidents() async throws -> [Incident] { try await get("/api/incidents") }

    func saveManual(_ p: ManualPayment) async throws {
        if let id = p.id { _ = try await request("/api/manual-payments/\(id)", method: "PUT", body: p) }
        else { _ = try await request("/api/manual-payments", method: "POST", body: p) }
    }
    func markPaid(_ id: Int) async throws { _ = try await request("/api/manual-payments/\(id)/paid", method: "POST") }
    func deleteManual(_ id: Int) async throws { _ = try await request("/api/manual-payments/\(id)", method: "DELETE") }
    func refresh() async throws { _ = try await request("/api/refresh", method: "POST") }
    func registerDevice(_ token: String) async throws {
        _ = try await request("/api/devices", method: "POST", body: ["token": token])
    }
    func testNotification() async throws { _ = try await request("/api/test-notification", method: "POST") }
}

extension String {
    var urlEscaped: String {
        addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-._~"))) ?? self
    }
}
