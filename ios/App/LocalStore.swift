import Foundation

/// Synchronous, private persistence for the two public Web UI records only. Never a credential store.
/// Reads never create/repair the JSON file. A corrupt or inaccessible file remains untouched.
final class LocalStore {
    static let promptName = "__ZIWEI_LOCAL_STORAGE_V1__"
    static let allowedKeys: Set<String> = ["ziwei-saved-charts-v1", "ziwei-ui-preferences-v1"]
    static let valueLimit = 256 * 1024
    static let totalLimit = 512 * 1024
    private let directory: URL
    private let file: URL
    private let lock = NSLock()

    enum Failure: Error {
        case unavailable, corrupt, invalid, quota
        var message: String {
            switch self {
            case .unavailable: return "无法读写本机资料，请稍后重试；已有资料未被重置。"
            case .corrupt: return "本机资料格式异常，原文件未被覆盖。请保留应用数据并重试。"
            case .invalid: return "本机存储请求无效；仅允许保存命盘与外观设置。"
            case .quota: return "本机资料超过存储上限，请先手动清理不需要的命盘。"
            }
        }
    }

    init(directory: URL) throws {
        guard directory.isFileURL else { throw Failure.unavailable }
        self.directory = directory.standardizedFileURL
        self.file = self.directory.appendingPathComponent("web-storage-v1.json", isDirectory: false)
        do {
            try FileManager.default.createDirectory(at: self.directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            try checkDirectory()
            try FileManager.default.setAttributes([.posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: self.directory.path)
            var excluded = self.directory
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try excluded.setResourceValues(values)
            // Fail closed before opening the Web UI if an existing file cannot be validated.
            _ = try readValues()
        } catch let failure as Failure { throw failure }
        catch { throw Failure.unavailable }
    }

    /// Fixed prompt protocol. Unknown gets return null; unknown sets are rejected, never persisted.
    func execute(_ input: [String: Any]) throws -> [String: Any] {
        lock.lock(); defer { lock.unlock() }
        guard let operation = input["operation"] as? String else { throw Failure.invalid }
        let fields = Set(input.keys)
        let permitted: Set<String>
        switch operation {
        case "get", "remove": permitted = ["operation", "key"]
        case "set": permitted = ["operation", "key", "value"]
        case "keys": permitted = ["operation"]
        default: throw Failure.invalid
        }
        guard fields == permitted else { throw Failure.invalid }
        var values = try readValues()
        if operation == "keys" { return ["ok": true, "value": values.keys.sorted()] }
        guard let key = input["key"] as? String else { throw Failure.invalid }
        switch operation {
        case "get":
            let value: Any = Self.allowedKeys.contains(key) ? (values[key].map { $0 as Any } ?? NSNull()) : NSNull()
            return ["ok": true, "value": value]
        case "remove":
            if Self.allowedKeys.contains(key), values.removeValue(forKey: key) != nil { try writeValues(values) }
            return ["ok": true]
        case "set":
            guard Self.allowedKeys.contains(key), let value = input["value"] as? String else { throw Failure.invalid }
            guard value.utf8.count <= Self.valueLimit else { throw Failure.quota }
            values[key] = value
            guard values.values.reduce(0, { $0 + $1.utf8.count }) <= Self.totalLimit else { throw Failure.quota }
            try writeValues(values)
            return ["ok": true]
        default: throw Failure.invalid
        }
    }

    private func checkDirectory() throws {
        let attributes = try FileManager.default.attributesOfItem(atPath: directory.path)
        guard attributes[.type] as? FileAttributeType == .typeDirectory else { throw Failure.unavailable }
    }

    private func readValues() throws -> [String: String] {
        do {
            try checkDirectory()
            let attributes: [FileAttributeKey: Any]
            do { attributes = try FileManager.default.attributesOfItem(atPath: file.path) }
            catch let error as NSError where error.domain == NSCocoaErrorDomain && [NSFileReadNoSuchFileError, NSFileNoSuchFileError].contains(error.code) {
                return [:] // A genuinely absent file is the only empty-store initialization.
            }
            guard attributes[.type] as? FileAttributeType == .typeRegular,
                ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 4 * 1024 * 1024 else { throw Failure.corrupt }
            let data = try Data(contentsOf: file, options: .mappedIfSafe)
            guard let root = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                Set(root.keys) == Set(["version", "values"]),
                let version = root["version"] as? Int, version == 1,
                let values = root["values"] as? [String: String],
                Set(values.keys).isSubset(of: Self.allowedKeys),
                values.values.allSatisfy({ $0.utf8.count <= Self.valueLimit }),
                values.values.reduce(0, { $0 + $1.utf8.count }) <= Self.totalLimit else { throw Failure.corrupt }
            return values
        } catch let failure as Failure { throw failure }
        catch { throw Failure.unavailable }
    }

    private func writeValues(_ values: [String: String]) throws {
        do {
            try checkDirectory()
            let data = try JSONSerialization.data(withJSONObject: ["version": 1, "values": values], options: [.sortedKeys])
            // Protected temporary file + atomic replacement: no partial JSON file on interruption.
            try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
            try FileManager.default.setAttributes([.posixPermissions: 0o600, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: file.path)
            var excluded = file
            var resources = URLResourceValues()
            resources.isExcludedFromBackup = true
            try excluded.setResourceValues(resources)
        } catch { throw Failure.unavailable }
    }
}
