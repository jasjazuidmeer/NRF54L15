import Foundation
import Security

/// Keeps the sign-in token in the iPhone's keychain. The password itself is never stored.
enum Keychain {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "eu.luciddreams.button",
        kSecAttrAccount as String: "session",
    ]

    static var token: String? {
        get {
            var find = query
            find[kSecReturnData as String] = true
            var result: AnyObject?
            guard SecItemCopyMatching(find as CFDictionary, &result) == errSecSuccess,
                let data = result as? Data
            else { return nil }
            return String(data: data, encoding: .utf8)
        }
        set {
            SecItemDelete(query as CFDictionary)
            guard let newValue else { return }
            var add = query
            add[kSecValueData as String] = Data(newValue.utf8)
            add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            SecItemAdd(add as CFDictionary, nil)
        }
    }
}
