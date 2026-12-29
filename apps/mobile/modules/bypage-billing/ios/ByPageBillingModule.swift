import ExpoModulesCore
import Foundation
import StoreKit

private typealias Fields = [String: String]
private typealias Purchase = StoreKit.Transaction

private func problem(_ message: String) -> NSError {
  NSError(domain: "ByPageBilling", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
}

private func price(_ product: Product, _ period: String?) -> Fields? {
  guard product.price > 0 else { return nil }
  if period == "once" {
    guard product.type == .consumable else { return nil }
  } else {
    guard product.type == .autoRenewable,
          let cycle = product.subscription?.subscriptionPeriod,
          cycle.value == 1,
          (period == "month" && cycle.unit == .month) ||
            (period == "year" && cycle.unit == .year) else { return nil }
  }
  return [
    "productId": product.id,
    "price": product.displayPrice,
    "priceKey": [product.id, product.price.description, product.displayPrice,
                 product.priceFormatStyle.currencyCode, period ?? ""].joined(separator: "|"),
  ]
}

private func receipt(_ result: VerificationResult<Purchase>) throws -> Fields {
  switch result {
  case let .verified(transaction):
    guard let token = transaction.appAccountToken else { throw problem("account_changed") }
    return [
      "productId": transaction.productID,
      "accountToken": token.uuidString.lowercased(),
      "transactionId": String(transaction.id),
      "signedTransaction": result.jwsRepresentation,
    ]
  case let .unverified(_, error):
    throw error
  }
}

private func buy(_ request: Fields) async throws -> [String: Any] {
  guard let id = request["productId"], let token = UUID(uuidString: request["paymentId"] ?? ""),
        let product = try await Product.products(for: [id]).first,
        let latest = price(product, request["period"]), latest["priceKey"] == request["priceKey"]
  else { throw problem("quote_changed") }
  if let subscription = product.subscription {
    let linked = Set((request["linkedAccounts"] ?? "").split(separator: ",").compactMap { UUID(uuidString: String($0)) })
    let old = request["oldProduct"] ?? ""
    let active = try await subscription.status.filter { $0.state == .subscribed || $0.state == .inGracePeriod }
    if !old.isEmpty || !active.isEmpty {
      guard active.count == 1, let status = active.first,
            case let .verified(current) = status.transaction,
            current.productID == old, current.productID != product.id,
            let account = current.appAccountToken, account == token || linked.contains(account)
      else { throw problem("subscription_conflict") }
    }
  }
  // StoreKit owns upgrades and scheduled changes within a subscription group.
  switch try await product.purchase(options: [.appAccountToken(token)]) {
  case .userCancelled: return ["state": "cancel"]
  case .pending: return ["state": "pending"]
  case let .success(result):
    let proof = try receipt(result)
    if proof["productId"] != id {
      if request["mode"] == "deferred" && proof["productId"] == request["oldProduct"] {
        return ["state": "scheduled"]
      }
      throw problem("subscription_conflict")
    }
    guard proof["accountToken"] == token.uuidString.lowercased() else { throw problem("account_changed") }
    return ["state": "paid", "receipt": proof]
  @unknown default: throw problem("unavailable")
  }
}

private func receipts(_ restore: Bool) async throws -> [Fields] {
  // Never prompt for an Apple ID on launch. Only the explicit Restore button invokes sync().
  if restore { try await AppStore.sync() }
  var results: [UInt64: Fields] = [:]
  func insert(_ result: VerificationResult<Purchase>) {
    guard case let .verified(transaction) = result,
          transaction.appAccountToken != nil, transaction.revocationDate == nil else { return }
    do { results[transaction.id] = try receipt(result) }
    catch { NSLog("[ByPageBilling] transaction validation failed %@", error as NSError) }
  }
  for await result in Purchase.unfinished { insert(result) }
  for await result in Purchase.currentEntitlements { insert(result) }
  return Array(results.values)
}

public final class ByPageBillingModule: Module {
  private var updates: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("ByPageBilling")
    Events("onStoreUpdate")

    OnStartObserving { [weak self] in
      self?.updates?.cancel()
      self?.updates = Task { [weak self] in
        for await _ in Purchase.updates {
          if Task.isCancelled { return }
          self?.sendEvent("onStoreUpdate", [:])
        }
      }
    }
    OnStopObserving { [weak self] in self?.updates?.cancel() }
    OnDestroy { [weak self] in self?.updates?.cancel() }

    AsyncFunction("products") { (queries: [Fields]) async throws -> [Fields] in
      let ids = Set(queries.compactMap { $0["productId"] })
      let products = try await Product.products(for: ids)
      return products.compactMap { product in
        guard let query = queries.first(where: { $0["productId"] == product.id }) else { return nil }
        return price(product, query["period"])
      }
    }
    AsyncFunction("purchase") { (order: Fields) async throws -> [String: Any] in
      try await buy(order)
    }
    AsyncFunction("receipts") { (restore: Bool) async throws -> [Fields] in
      try await receipts(restore)
    }
    AsyncFunction("finish") { (id: String, account: String) async throws in
      guard let token = UUID(uuidString: account) else { throw problem("account_changed") }
      // Only invoked after the signed transaction has been accepted and credited server-side.
      for await result in Purchase.unfinished {
        guard case let .verified(transaction) = result, String(transaction.id) == id else { continue }
        guard transaction.appAccountToken == token else { throw problem("account_changed") }
        await transaction.finish()
        return
      }
    }
  }
}
