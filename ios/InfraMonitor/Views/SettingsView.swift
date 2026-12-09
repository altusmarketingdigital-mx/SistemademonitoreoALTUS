import SwiftUI

struct SettingsView: View {
    @Environment(AppStore.self) private var store
    var isOnboarding = false
    @State private var url = UserDefaults.standard.string(forKey: "serverURL") ?? ""
    @State private var token = Keychain.get("apiToken") ?? ""
    @State private var message: String?
    @State private var busy = false

    var body: some View {
        Form {
            if isOnboarding {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "gauge.with.dots.needle.67percent").font(.largeTitle).foregroundStyle(.tint)
                        Text("Conecta tu servidor").font(.title2.bold())
                        Text("Ingresa la URL donde corre el servidor del monitor y el API_TOKEN que definiste en su archivo .env.")
                            .foregroundStyle(.secondary)
                    }
                    .padding(.vertical, 6)
                }
            }
            Section("Servidor") {
                TextField("https://monitor.tudominio.com", text: $url)
                    .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField("API_TOKEN", text: $token)
                Button {
                    busy = true
                    Task {
                        let err = await store.saveSettings(url: url, token: token)
                        message = err ?? "Conectado ✓"
                        busy = false
                    }
                } label: {
                    HStack { Text("Guardar y probar"); if busy { Spacer(); ProgressView() } }
                }
                .disabled(url.isEmpty || token.isEmpty || busy)
                if let message { Text(message).font(.footnote).foregroundStyle(message.hasSuffix("✓") ? .green : .red) }
            }
            if !isOnboarding {
                Section("Notificaciones") {
                    Button("Enviar notificación de prueba") {
                        Task {
                            do { try await APIClient.current.testNotification(); message = "Enviada ✓" }
                            catch { message = error.localizedDescription }
                        }
                    }
                    Text("Las alertas push requieren configurar APNS_* en el servidor. Si no, las recibirás por Telegram.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Acerca de") {
                    LabeledContent("Proveedores activos", value: store.summary?.providersConfigured.map(Providers.name).joined(separator: ", ") ?? "—")
                    LabeledContent("Versión", value: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "1.0")
                }
            }
        }
        .navigationTitle(isOnboarding ? "Bienvenido" : "Ajustes")
    }
}
