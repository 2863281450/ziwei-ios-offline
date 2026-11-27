import Foundation
import Security
import ZiweiCore

/// Only public settings are stored in the private directory. Credentials remain in a non-synchronizing,
/// device-only Keychain item bound to the installation, configuration generation and service origin.
final class ConfigStore: @unchecked Sendable {
    private static let installationLock = NSLock()
    private let lock = NSLock()
    private let directory: URL
    private let configURL: URL
    private let service: String
    private let installationID: String
    private var failClosed = false

    init(directory: URL) throws {
        self.directory = directory.standardizedFileURL
        self.configURL = self.directory.appendingPathComponent("ai-config.json", isDirectory: false)
        self.service = (Bundle.main.bundleIdentifier ?? "org.local.ziweidoushu.ios") + ".ai-keychain.v1"
        Self.installationLock.lock()
        defer { Self.installationLock.unlock() }
        self.installationID = try Self.initializeInstallation(directory: self.directory, configURL: self.configURL, service: self.service)
    }
    func publicSettings() throws -> [String: Any] {
        lock.lock(); defer { lock.unlock() }
        return try readLocked().publicJSON
    }
    func read() throws -> AIConfig {
        lock.lock(); defer { lock.unlock() }
        return try readLocked()
    }
    func save(_ payload: [String: Any]) throws -> [String: Any] {
        lock.lock(); defer { lock.unlock() }
        guard !failClosed else { throw Self.closedFailure }
        try AIValidation.requireFields(payload, allowed: ["baseUrl", "model", "apiKey", "maxTokens"])
        let baseURL = try AIValidation.baseURL(payload["baseUrl"])
        let model = try AIValidation.model(payload["model"])
        let previous = try loadPublic()
        let cap: Int
        if payload.keys.contains("maxTokens") { cap = try AIValidation.maxTokens(payload["maxTokens"]) }
        else { cap = previous.config.maxTokens }
        let supplied = payload["apiKey"]
        let fresh = supplied != nil && !((supplied as? String) == "")
        let key: String
        if fresh { key = try AIValidation.apiKey(supplied) }
        else {
            let current = try readLocked()
            guard !current.apiKey.isEmpty else { throw NativeFailure(status: 400, message: "请先填写 API Key。") }
            let requestedOrigin = try AIValidation.origin(baseURL)
            let previousOrigin = try AIValidation.origin(current.baseURL)
            guard requestedOrigin == previousOrigin else {
                throw NativeFailure(status: 400, message: "更换 API 服务来源时，请重新填写 API Key。")
            }
            key = current.apiKey
        }
        let origin = try AIValidation.origin(baseURL)
        let credentialID: String
        if fresh { credentialID = UUID().uuidString }
        else if let existing = previous.credentialID { credentialID = existing }
        else { throw Self.closedFailure }
        let next = AIConfig(baseURL: baseURL, model: model, maxTokens: cap, apiKey: key)
        let publicObject: [String: Any] = ["version": 1, "baseUrl": baseURL, "model": model, "maxTokens": cap, "credentialID": credentialID]
        let publicBytes = try Self.json(publicObject)
        let newCredential = try Self.json(["version": 1, "installationID": installationID, "credentialID": credentialID, "origin": origin, "key": key])
        let oldFile = try Self.readOptional(configURL, limit: 16 * 1024)
        let oldCredential = try Keychain.read(service: service)
        do {
            // Write the credential first. Until the public file commits, its generation/origin cannot
            // match the old configuration, so concurrent/restarted readers fail closed rather than leak.
            if fresh { try Keychain.write(newCredential, service: service) }
            try Self.writeProtected(publicBytes, to: configURL)
            return next.publicJSON
        } catch {
            var restored = true
            do {
                if let oldCredential { try Keychain.write(oldCredential, service: service) }
                else { try Keychain.delete(service: service) }
            } catch { restored = false }
            do {
                if let oldFile { try Self.writeProtected(oldFile, to: configURL) }
                else { try Self.removeOptional(configURL) }
            } catch { restored = false }
            if !restored {
                failClosed = true
                // Best effort removal plus mandatory generation/origin checks on future launches.
                try? Keychain.delete(service: service)
            }
            throw NativeFailure(status: 500, message: "AI 配置保存失败，已停止使用不完整配置；请重新检查并保存设置。")
        }
    }
    private struct PublicState { let config: AIConfig; let credentialID: String? }
    private func loadPublic() throws -> PublicState {
        guard !failClosed else { throw Self.closedFailure }
        guard let data = try Self.readOptional(configURL, limit: 16 * 1024) else { return PublicState(config: .defaults, credentialID: nil) }
        do {
            guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  try AIValidation.integer(value["version"], minimum: 1, maximum: 1) == 1,
                  let credential = value["credentialID"] as? String, UUID(uuidString: credential) != nil else { throw Self.closedFailure }
            let cap: Int
            if value.keys.contains("maxTokens") { cap = try AIValidation.maxTokens(value["maxTokens"]) }
            else { cap = AIValidation.defaultMaxTokens }
            let config = AIConfig(baseURL: try AIValidation.baseURL(value["baseUrl"]), model: try AIValidation.model(value["model"]),
                                  maxTokens: cap, apiKey: "")
            return PublicState(config: config, credentialID: credential)
        } catch { throw NativeFailure(status: 500, message: "本机 AI 配置无法读取，原配置未被修改，请检查设置。") }
    }
    private func readLocked() throws -> AIConfig {
        let state = try loadPublic()
        guard let credentialID = state.credentialID else { return state.config }
        guard let data = try Keychain.read(service: service), data.count <= 16 * 1024 else { throw Self.closedFailure }
        do {
            guard let record = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                  try AIValidation.integer(record["version"], minimum: 1, maximum: 1) == 1,
                  record["installationID"] as? String == installationID,
                  record["credentialID"] as? String == credentialID,
                  record["origin"] as? String == (try AIValidation.origin(state.config.baseURL)) else { throw Self.closedFailure }
            let key = try AIValidation.apiKey(record["key"])
            return AIConfig(baseURL: state.config.baseURL, model: state.config.model, maxTokens: state.config.maxTokens, apiKey: key)
        } catch { throw Self.closedFailure }
    }
    private static var closedFailure: NativeFailure {
        NativeFailure(status: 500, message: "密钥与本机配置不匹配或暂不可用，已停止发送；请在 AI 设置重新填写密钥。")
    }
    private static func initializeInstallation(directory: URL, configURL: URL, service: String) throws -> String {
        do {
            var attributes: [FileAttributeKey: Any] = [.posixPermissions: 0o700]
            #if os(iOS)
            attributes[.protectionKey] = FileProtectionType.completeUntilFirstUserAuthentication
            #endif
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: attributes)
            let properties = try directory.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
            guard properties.isDirectory == true, properties.isSymbolicLink != true else { throw closedFailure }
            try protect(directory)
            let markerURL = directory.appendingPathComponent("ai-installation.json", isDirectory: false)
            if let marker = try readOptional(markerURL, limit: 4096) {
                guard let value = try JSONSerialization.jsonObject(with: marker) as? [String: Any],
                      try AIValidation.integer(value["version"], minimum: 1, maximum: 1) == 1,
                      let id = value["installationID"] as? String, UUID(uuidString: id) != nil else { throw closedFailure }
                return id
            }
            // Only a genuine missing marker AND missing config is a new installation. Any permission,
            // protection, malformed-file or I/O error above throws and must never erase a valid Keychain.
            guard try readOptional(configURL, limit: 16 * 1024) == nil else { throw closedFailure }
            try Keychain.delete(service: service)
            let id = UUID().uuidString
            try writeProtected(json(["version": 1, "installationID": id]), to: markerURL)
            return id
        } catch { throw NativeFailure(status: 500, message: "本机安全存储无法初始化；原有设置未自动重置，请解锁设备后重试。") }
    }
    private static func missing(_ error: Error) -> Bool {
        let value = error as NSError
        return value.domain == NSCocoaErrorDomain && [NSFileNoSuchFileError, NSFileReadNoSuchFileError].contains(value.code)
    }
    private static func readOptional(_ url: URL, limit: Int) throws -> Data? {
        do {
            let properties = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
            guard properties.isRegularFile == true, properties.isSymbolicLink != true,
                  let size = properties.fileSize, size >= 0, size <= limit else { throw closedFailure }
            let handle = try FileHandle(forReadingFrom: url)
            defer { try? handle.close() }
            let data = try handle.read(upToCount: limit + 1) ?? Data()
            guard data.count <= limit else { throw closedFailure }
            return data
        } catch {
            if missing(error) { return nil }
            throw NativeFailure(status: 500, message: "本机配置文件无法安全读取，原文件未被修改。")
        }
    }
    private static func protect(_ url: URL) throws {
        var target = url
        var values = URLResourceValues(); values.isExcludedFromBackup = true
        try target.setResourceValues(values)
        #if os(iOS)
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
        #endif
    }
    private static func writeProtected(_ data: Data, to url: URL) throws {
        #if os(iOS)
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: url, options: .atomic)
        #endif
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        try protect(url)
    }
    private static func removeOptional(_ url: URL) throws {
        do { try FileManager.default.removeItem(at: url) }
        catch { if !missing(error) { throw error } }
    }
    private static func json(_ value: [String: Any]) throws -> Data {
        do { return try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) }
        catch { throw NativeFailure(status: 500, message: "本机 AI 配置编码失败。") }
    }
    private enum Keychain {
        private static func query(service: String) -> [String: Any] {
            [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
             kSecAttrAccount as String: "api-key", kSecAttrSynchronizable as String: false]
        }
        static func read(service: String) throws -> Data? {
            var query = self.query(service: service)
            query[kSecReturnData as String] = true; query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(query as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess, let data = result as? Data else { throw ConfigStore.closedFailure }
            return data
        }
        static func write(_ data: Data, service: String) throws {
            let query = self.query(service: service)
            let attributes: [String: Any] = [kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
                kSecAttrSynchronizable as String: false]
            let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
            if status == errSecSuccess { return }
            guard status == errSecItemNotFound else { throw ConfigStore.closedFailure }
            var added = query; for (key, value) in attributes { added[key] = value }
            guard SecItemAdd(added as CFDictionary, nil) == errSecSuccess else { throw ConfigStore.closedFailure }
        }
        static func delete(service: String) throws {
            let status = SecItemDelete(query(service: service) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw ConfigStore.closedFailure }
        }
    }
}
