import SwiftUI

struct PaymentsView: View {
    @Environment(AppStore.self) private var store
    @State private var editing: ManualPayment?
    @State private var showNew = false

    var body: some View {
        List {
            if let p = store.payments {
                if !p.monthlyEstimate.isEmpty {
                    Section {
                        ForEach(p.monthlyEstimate.keys.sorted(), id: \.self) { cur in
                            LabeledContent("Gasto recurrente estimado (\(cur))") {
                                Text("\(Fmt.money(p.monthlyEstimate[cur] ?? 0, cur))/mes").monospacedDigit().bold()
                            }
                        }
                    }
                }
                let groups: [PaymentGroup] = [
                    PaymentGroup(title: "Vencidos", items: p.items.filter { $0.state == .overdue }),
                    PaymentGroup(title: "Próximos", items: p.items.filter { $0.state == .due_soon }),
                    PaymentGroup(title: "Al día", items: p.items.filter { $0.state == .paid || $0.state == .unknown }),
                    PaymentGroup(title: "Gratis", items: p.items.filter { $0.state == .free }),
                ].filter { !$0.items.isEmpty }
                ForEach(groups) { group in
                    Section(group.title) {
                        ForEach(group.items) { item in
                            PaymentRow(p: item)
                                .swipeActions(edge: .trailing) {
                                    if let id = item.manualId {
                                        Button(role: .destructive, action: { Task { try? await APIClient.current.deleteManual(id); await store.reloadAll() } }) {
                                            Label("Eliminar", systemImage: "trash")
                                        }
                                        Button { Task { await edit(id) } } label: { Label("Editar", systemImage: "pencil") }.tint(.blue)
                                    }
                                }
                                .swipeActions(edge: .leading) {
                                    if let id = item.manualId {
                                        Button(action: { Task { try? await APIClient.current.markPaid(id); await store.reloadAll() } }) {
                                            Label("Pagado", systemImage: "checkmark")
                                        }
                                        .tint(.green)
                                    } else if let u = item.dashboardUrl, let url = URL(string: u) {
                                        Link(destination: url) { Label("Abrir", systemImage: "arrow.up.right.square") }
                                    }
                                }
                        }
                    }
                }
                Section {
                } footer: {
                    Text("Desliza a la derecha en un pago manual para marcarlo como pagado (avanza al siguiente periodo). Render y Supabase no exponen facturas por API: agrégalos con el botón +.")
                }
            }
        }
        .navigationTitle("Pagos")
        .refreshable { await store.reloadAll() }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button { showNew = true } label: { Image(systemName: "plus") }
            }
        }
        .sheet(isPresented: $showNew) {
            ManualPaymentForm(payment: ManualPayment(provider: "render", name: "", amount: 0, currency: "USD",
                                                     period: "monthly", next_due: ISO.dayString(.now), auto_renew: true, notes: ""))
        }
        .sheet(item: $editing) { p in ManualPaymentForm(payment: p) }
    }

    private func edit(_ id: Int) async {
        let list = (try? await APIClient.current.manualPayments()) ?? []
        editing = list.first { $0.id == id }
    }
}

extension ManualPayment: Identifiable {}

struct PaymentGroup: Identifiable {
    let title: String
    let items: [PaymentItem]
    var id: String { title }
}

struct ManualPaymentForm: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State var payment: ManualPayment
    @State private var date = Date()
    @State private var saving = false

    var body: some View {
        NavigationStack {
            Form {
                Picker("Proveedor", selection: $payment.provider) {
                    ForEach(Providers.order.filter { $0 != "http" } + ["otro"], id: \.self) { Text(Providers.name($0)).tag($0) }
                }
                TextField("Concepto (ej. Render · Starter)", text: $payment.name)
                HStack {
                    TextField("Monto", value: $payment.amount, format: .number.precision(.fractionLength(2)))
                        .keyboardType(.decimalPad)
                    Picker("", selection: $payment.currency) {
                        ForEach(["USD", "MXN", "EUR"], id: \.self) { Text($0) }
                    }
                    .labelsHidden()
                }
                Picker("Periodo", selection: $payment.period) {
                    Text("Mensual").tag("monthly"); Text("Anual").tag("yearly"); Text("Una vez").tag("once")
                }
                DatePicker("Próximo cobro", selection: $date, displayedComponents: .date)
                Toggle("Cobro automático", isOn: $payment.auto_renew)
                TextField("Notas", text: Binding(get: { payment.notes ?? "" }, set: { payment.notes = $0 }))
            }
            .navigationTitle(payment.id == nil ? "Nuevo pago" : "Editar pago")
            .navigationBarTitleDisplayMode(.inline)
            .onAppear { date = payment.next_due.isoDate ?? .now }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancelar") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Guardar") {
                        saving = true
                        payment.next_due = ISO.dayString(date)
                        Task {
                            try? await APIClient.current.saveManual(payment)
                            await store.reloadAll()
                            dismiss()
                        }
                    }
                    .disabled(payment.name.isEmpty || saving)
                }
            }
        }
    }
}
