import SwiftUI

struct StatusDot: View {
    let status: Status
    var size: CGFloat = 10
    var body: some View {
        Circle().fill(status.color).frame(width: size, height: size)
    }
}

struct Pill: View {
    let text: String
    let color: Color
    var body: some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 3)
            .background(color.opacity(0.15), in: Capsule())
            .foregroundStyle(color)
            .lineLimit(1)
    }
}

struct MetricBar: View {
    let metric: Metric
    private var color: Color {
        guard let p = metric.pct else { return .accentColor }
        return p >= 95 ? .red : p >= 80 ? .orange : .green
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(metric.label).foregroundStyle(.secondary)
                Spacer()
                Text("\(Fmt.num(metric.value)) / \(Fmt.num(metric.limit ?? 0)) \(metric.unit) · \(Fmt.num(metric.pct ?? 0, 0))%")
                    .monospacedDigit()
            }
            .font(.caption)
            ProgressView(value: min(metric.pct ?? 0, 100), total: 100).tint(color)
        }
    }
}

struct MetricValue: View {
    let metric: Metric
    var body: some View {
        HStack {
            Text(metric.label).foregroundStyle(.secondary)
            Spacer()
            Text(["USD", "MXN", "EUR"].contains(metric.unit)
                 ? Fmt.money(metric.value, metric.unit)
                 : "\(Fmt.num(metric.value)) \(metric.unit)")
                .monospacedDigit()
        }
        .font(.caption)
    }
}

struct BillingLine: View {
    let billing: BillingInfo
    var body: some View {
        HStack(spacing: 6) {
            Pill(text: billing.state.label, color: billing.state.color)
            if let a = billing.amount { Text(Fmt.money(a, billing.currency)) }
            if let d = billing.renewsAt ?? billing.expiresAt {
                Text("· \(billing.renewsAt != nil ? "renueva" : "vence") \(Fmt.date(d))")
            }
            if billing.autoRenew == true { Image(systemName: "arrow.triangle.2.circlepath").help("Renovación automática") }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(1)
    }
}

struct ResourceRow: View {
    let r: Resource
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .top) {
                StatusDot(status: r.status).padding(.top, 5)
                VStack(alignment: .leading, spacing: 2) {
                    Text(r.name).font(.body.weight(.semibold)).lineLimit(1)
                    Text([Providers.name(r.provider), Kinds.name(r.kind), r.plan].compactMap { $0 }.joined(separator: " · "))
                        .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer()
                Pill(text: r.statusText.isEmpty ? r.status.label : r.statusText, color: r.status.color)
            }
            if !r.reasons.isEmpty {
                Text(r.reasons.prefix(2).joined(separator: " · "))
                    .font(.caption).foregroundStyle(r.status.color).lineLimit(2)
            }
            ForEach((r.capacity + r.performance).filter { $0.limit != nil }) { MetricBar(metric: $0) }
            if let b = r.billing { BillingLine(billing: b) }
        }
        .padding(.vertical, 4)
    }
}

struct PaymentRow: View {
    let p: PaymentItem
    var body: some View {
        HStack(alignment: .top) {
            Circle().fill(p.state.color).frame(width: 10, height: 10).padding(.top, 5)
            VStack(alignment: .leading, spacing: 2) {
                Text(p.name).font(.body.weight(.medium)).lineLimit(1)
                Text("\(Providers.name(p.provider))\(p.source == "manual" ? " (manual)" : "") · \(p.autoRenew == true ? "automático" : "manual")")
                    .font(.caption).foregroundStyle(.secondary)
                if let n = p.note { Text(n).font(.caption2).foregroundStyle(.secondary).lineLimit(2) }
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                if let a = p.amount { Text(Fmt.money(a, p.currency)).monospacedDigit() }
                Text(p.dueDate != nil ? "\(Fmt.date(p.dueDate)) · \(Fmt.days(p.daysLeft))" : "")
                    .font(.caption).foregroundStyle(p.state == .overdue ? .red : .secondary)
            }
        }
    }
}

struct ErrorBanner: View {
    let message: String
    var body: some View {
        Label(message, systemImage: "exclamationmark.triangle.fill")
            .font(.footnote)
            .foregroundStyle(.white)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.red.gradient, in: RoundedRectangle(cornerRadius: 10))
    }
}
