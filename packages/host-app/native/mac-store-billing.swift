import Foundation
import StoreKit
import Security

private let productID = "ai.aglit.desktop.monthly"
private let bundleID = "ai.aglit.desktop.store"
private let teamID = "JXF6MR68Q8"
private enum BillingFailure: Error { case invalid, context, unavailable, unverified }
public typealias Reply = @convention(c) (UnsafePointer<CChar>, UnsafeMutableRawPointer?) -> Void

@MainActor private enum Billing {
    static var unfinished: [UInt64: StoreKit.Transaction] = [:]
    static func requireStoreContext() throws {
        var code: SecCode?, requirement: SecRequirement?
        // Apple re-signs App Store and TestFlight builds with distinct leaf markers.
        // Keep the team and app identity in their signed entitlements.
        let text = "anchor apple generic and identifier \"\(bundleID)\" and " +
            "entitlement[\"com.apple.developer.team-identifier\"] = \"\(teamID)\" and " +
            "entitlement[\"com.apple.application-identifier\"] = \"\(teamID).\(bundleID)\" and " +
            "entitlement[\"com.apple.security.app-sandbox\"] exists and " +
            "(certificate leaf[field.1.2.840.113635.100.6.1.9] exists or certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists or certificate leaf[subject.OU] = \"\(teamID)\")"
        guard Bundle.main.bundleIdentifier == bundleID,
              SecCodeCopySelf([], &code) == errSecSuccess, let code,
              SecRequirementCreateWithString(text as CFString, [], &requirement) == errSecSuccess, let requirement,
              SecCodeCheckValidity(code, [], requirement) == errSecSuccess else { throw BillingFailure.context }
        var staticCode: SecStaticCode?, information: CFDictionary?
        guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
              SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let values = information as? [String: Any],
              let entitlements = values[kSecCodeInfoEntitlementsDict as String] as? [String: Any],
              let sandbox = entitlements["com.apple.security.app-sandbox"] as? NSNumber,
              CFGetTypeID(sandbox) == CFBooleanGetTypeID(), sandbox.boolValue else { throw BillingFailure.context }
    }
    static func transaction(_ value: VerificationResult<StoreKit.Transaction>, account: UUID) throws -> [String: String]? {
        guard case .verified(let transaction) = value else { throw BillingFailure.unverified }
        guard transaction.productID == productID, transaction.appAccountToken == account else { return nil }
        unfinished[transaction.id] = transaction
        return ["transactionId": String(transaction.id), "purchaseId": String(transaction.originalID)]
    }
    static func request(_ input: [String: Any]) async throws -> [String: Any] {
        guard let action = input["action"] as? String else { throw BillingFailure.invalid }
        let keys = Set(input.keys)
        let account = (input["appleAccountToken"] as? String).flatMap(UUID.init(uuidString:))
        switch action {
        case "catalog", "context": guard keys == ["action"] else { throw BillingFailure.invalid }
        case "purchase", "restore", "current": guard keys == ["action", "appleAccountToken"], account != nil else { throw BillingFailure.invalid }
        case "finish": guard keys == ["action", "transactionId"], let text = input["transactionId"] as? String,
                              let id = UInt64(text), id > 0, String(id) == text else { throw BillingFailure.invalid }
        default: throw BillingFailure.invalid
        }
        // The signed MAS process supplies app identity. A first sandbox install
        // may have no receipt until purchase; StoreKit verifies each transaction.
        try requireStoreContext()
        if action == "context" { return ["valid": true] }
        if action == "finish" {
            let id = UInt64(input["transactionId"] as! String)!
            guard let transaction = unfinished[id] else { throw BillingFailure.unavailable }
            await transaction.finish()
            unfinished.removeValue(forKey: id)
            return ["finished": true]
        }
        if action == "restore" { try await AppStore.sync() }
        if action == "current" || action == "restore" {
            var rows: [[String: String]] = []
            for await value in StoreKit.Transaction.currentEntitlements {
                if let row = try transaction(value, account: account!) { rows.append(row) }
                guard rows.count <= 8 else { throw BillingFailure.unavailable }
            }
            return ["transactions": rows]
        }
        guard let product = try await Product.products(for: [productID]).first,
              product.id == productID, product.type == .autoRenewable,
              let subscription = product.subscription, subscription.subscriptionPeriod.unit == .month,
              subscription.subscriptionPeriod.value == 1 else { throw BillingFailure.unavailable }
        if action == "catalog" {
            let offer = subscription.introductoryOffer
            let monthFree = offer?.paymentMode == .freeTrial && offer?.period.unit == .month &&
                offer?.period.value == 1 && offer?.periodCount == 1
            let eligible = await subscription.isEligibleForIntroOffer
            return ["price": product.displayPrice, "trialAvailable": monthFree && eligible]
        }
        guard AppStore.canMakePayments else { throw BillingFailure.unavailable }
        switch try await product.purchase(options: [.appAccountToken(account!)]) {
        case .success(let value):
            guard let row = try transaction(value, account: account!) else { throw BillingFailure.unverified }
            return ["transactions": [row]]
        case .userCancelled: return ["cancelled": true]
        case .pending: return ["pending": true]
        @unknown default: throw BillingFailure.unavailable
        }
    }
}

@_cdecl("aglit_store_billing_request")
public func aglitStoreBillingRequest(_ raw: UnsafePointer<CChar>, _ reply: Reply, _ context: UnsafeMutableRawPointer?) {
    let text = String(cString: raw)
    Task { @MainActor in
        let result: [String: Any]
        do {
            guard text.utf8.count <= 4096, let bytes = text.data(using: .utf8),
                  let input = try JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { throw BillingFailure.invalid }
            result = ["ok": true, "result": try await Billing.request(input)]
        } catch {
            let code: String
            switch error {
            case BillingFailure.invalid: code = "STORE_REQUEST_INVALID"
            case BillingFailure.context: code = "STORE_CONTEXT_REQUIRED"
            case BillingFailure.unverified: code = "STORE_TRANSACTION_UNVERIFIED"
            default: code = "STORE_UNAVAILABLE"
            }
            result = ["ok": false, "code": code]
        }
        let bytes = (try? JSONSerialization.data(withJSONObject: result)) ?? Data("{\"ok\":false,\"code\":\"STORE_UNAVAILABLE\"}".utf8)
        String(decoding: bytes, as: UTF8.self).withCString { reply($0, context) }
    }
}
