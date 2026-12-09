import Foundation
import Observation

@MainActor
@Observable
final class AppStore {
    var summary: Summary?
    var resources: [Resource] = []
    var payments: PaymentsResponse?
    var incidents: [Incident] = []
    var isLoading = false
    var error: String?
    var configured: Bool = APIClient.current.isConfigured

    /// Recurso a abrir cuando se toca una notificación push.
    var deepLinkResourceId: String?

    private var api: APIClient { APIClient.current }

    func reloadAll() async {
        configured = api.isConfigured
        guard configured else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            async let s = api.summary()
            async let r = api.resources()
            async let p = api.payments()
            async let i = api.incidents()
            let (sv, rv, pv, iv) = try await (s, r, p, i)
            summary = sv
            resources = rv
            payments = pv
            incidents = iv
            error = nil
        } catch {
            self.error = error.localizedDescription
        }
    }

    func forceRefresh() async {
        try? await api.refresh()
        try? await Task.sleep(for: .seconds(6))
        await reloadAll()
    }

    func saveSettings(url: String, token: String) async -> String? {
        var u = url.trimmingCharacters(in: .whitespacesAndNewlines)
        if !u.isEmpty && !u.hasPrefix("http") { u = "https://" + u }
        UserDefaults.standard.set(u, forKey: "serverURL")
        Keychain.set("apiToken", token.trimmingCharacters(in: .whitespacesAndNewlines))
        await reloadAll()
        if let pushToken = UserDefaults.standard.string(forKey: "apnsToken") {
            try? await api.registerDevice(pushToken)
        }
        return error
    }

    func registerPush(token: String) async {
        UserDefaults.standard.set(token, forKey: "apnsToken")
        guard api.isConfigured else { return }
        try? await api.registerDevice(token)
    }
}
