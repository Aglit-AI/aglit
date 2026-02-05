//
//  SharedKeychainModule.swift
//  AglitAI
//
//  Native module for storing encryption keys in shared keychain
//  accessible by both main app and NotificationService extension.
//

import Foundation
import Security
import React

@objc(SharedKeychainModule)
class SharedKeychainModule: NSObject {

    private static let keychainAccessGroupSuffix = "group.ai.aglit.mobile"
    private static let encryptionKeyService = "ai.aglit.mobile.encryptionPrivateKey"

    private static func resolveKeychainAccessGroup() -> String {
        guard let prefix = Bundle.main.object(forInfoDictionaryKey: "AppIdentifierPrefix") as? String,
              !prefix.isEmpty else {
            return keychainAccessGroupSuffix
        }

        let normalizedPrefix = prefix.hasSuffix(".") ? prefix : "\(prefix)."
        return "\(normalizedPrefix)\(keychainAccessGroupSuffix)"
    }

    /// Store the encryption private key in the shared keychain
    @objc
    func storeEncryptionKey(_ privateKeyBase64: String, resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        guard let data = privateKeyBase64.data(using: .utf8) else {
            rejecter("INVALID_DATA", "Failed to encode private key", nil)
            return
        }

        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()

        // Delete existing key first
        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup
        ]
        SecItemDelete(deleteQuery as CFDictionary)

        // Add new key
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock
        ]

        let status = SecItemAdd(addQuery as CFDictionary, nil)

        if status == errSecSuccess {
            NSLog("[SharedKeychain] Successfully stored encryption key")
            resolver(true)
        } else {
            NSLog("[SharedKeychain] Failed to store encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to store key in keychain: \(status)", nil)
        }
    }

    /// Retrieve the encryption private key from the shared keychain
    @objc
    func getEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        if status == errSecSuccess, let data = result as? Data, let string = String(data: data, encoding: .utf8) {
            NSLog("[SharedKeychain] Successfully retrieved encryption key")
            resolver(string)
        } else if status == errSecItemNotFound {
            NSLog("[SharedKeychain] No encryption key found")
            resolver(nil)
        } else {
            NSLog("[SharedKeychain] Failed to retrieve encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to retrieve key from keychain: \(status)", nil)
        }
    }

    /// Delete the encryption private key from the shared keychain
    @objc
    func deleteEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup
        ]

        let status = SecItemDelete(query as CFDictionary)

        if status == errSecSuccess || status == errSecItemNotFound {
            NSLog("[SharedKeychain] Successfully deleted encryption key")
            resolver(true)
        } else {
            NSLog("[SharedKeychain] Failed to delete encryption key: %d", status)
            rejecter("KEYCHAIN_ERROR", "Failed to delete key from keychain: \(status)", nil)
        }
    }

    /// Check if encryption key exists in shared keychain
    @objc
    func hasEncryptionKey(_ resolver: @escaping RCTPromiseResolveBlock, rejecter: @escaping RCTPromiseRejectBlock) {
        let accessGroup = SharedKeychainModule.resolveKeychainAccessGroup()
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: SharedKeychainModule.encryptionKeyService,
            kSecAttrAccessGroup as String: accessGroup,
            kSecReturnData as String: false
        ]

        let status = SecItemCopyMatching(query as CFDictionary, nil)
        resolver(status == errSecSuccess)
    }

    @objc
    static func requiresMainQueueSetup() -> Bool {
        return false
    }
}
