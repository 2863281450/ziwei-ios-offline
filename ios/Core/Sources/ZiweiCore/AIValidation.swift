import Foundation
import CoreFoundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public struct NativeFailure: Error, Equatable, Sendable {
    public let status: Int
    public let message: String
    public init(status: Int, message: String) { self.status = status; self.message = message }
}

public struct AIConfig: Sendable {
    public let baseURL: String
    public let model: String
    public let maxTokens: Int
    public let apiKey: String
    public init(baseURL: String, model: String, maxTokens: Int, apiKey: String) {
        self.baseURL = baseURL; self.model = model; self.maxTokens = maxTokens; self.apiKey = apiKey
    }
    public static let defaults = AIConfig(baseURL: "https://api.openai.com/v1", model: "gpt-6.2-sol", maxTokens: 4096, apiKey: "")
    public var publicJSON: [String: Any] {
        ["configured": !apiKey.isEmpty, "baseUrl": baseURL, "model": model, "maxTokens": maxTokens]
    }
}

public enum AIValidation {
    public static let defaultMaxTokens = 4096
    public static let minimumMaxTokens = 256
    public static let maximumMaxTokens = 16384
    public static let maximumModelsBytes = 1024 * 1024

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }
    public static func string(_ value: Any?, maximumUTF16: Int, trim: Bool = true) throws -> String {
        guard let raw = value as? String, raw.utf16.count <= maximumUTF16,
              !raw.unicodeScalars.contains(where: { $0.value <= 8 || $0.value == 11 || $0.value == 12 || (14...31).contains($0.value) || $0.value == 127 }),
              !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw NativeFailure(status: 400, message: "文字字段无效、为空或过长。")
        }
        return trim ? raw.trimmingCharacters(in: .whitespacesAndNewlines) : raw
    }
    public static func integer(_ value: Any?, minimum: Int, maximum: Int) throws -> Int {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
            throw NativeFailure(status: 400, message: "数值字段必须是有效整数。")
        }
        let raw = number.doubleValue
        guard raw.isFinite, raw.rounded(.towardZero) == raw, raw >= Double(minimum), raw <= Double(maximum) else {
            throw NativeFailure(status: 400, message: "数值字段超出允许的整数范围。")
        }
        return Int(raw)
    }
    public static func maxTokens(_ value: Any?) throws -> Int {
        do { return try integer(value, minimum: minimumMaxTokens, maximum: maximumMaxTokens) }
        catch { throw NativeFailure(status: 400, message: "生成上限必须是 256–16384 之间的整数。") }
    }
    public static func isLoopback(_ host: String) -> Bool {
        ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host.lowercased())
    }
    public static func baseURL(_ value: Any?) throws -> String {
        let raw = try string(value, maximumUTF16: 2048)
        guard !raw.contains("\\"), let components = URLComponents(string: raw), let scheme = components.scheme?.lowercased(),
              let host = components.host, !host.isEmpty, !host.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) }),
              components.user == nil, components.password == nil, components.query == nil, components.fragment == nil,
              components.port.map({ (0...65535).contains($0) }) ?? true,
              scheme == "https" || (scheme == "http" && isLoopback(host)), let url = components.url,
              url.host != nil else {
            throw NativeFailure(status: 400, message: "API 地址仅支持 HTTPS 或本机 HTTP，且不能包含凭据、查询或片段。")
        }
        var result = url.absoluteString
        while result.hasSuffix("/") { result.removeLast() }
        return result
    }
    public static func origin(_ value: String) throws -> String {
        let normalized = try baseURL(value)
        guard let components = URLComponents(string: normalized), let scheme = components.scheme?.lowercased(), var host = components.host?.lowercased() else {
            throw NativeFailure(status: 400, message: "API 地址无效。")
        }
        if host.contains(":") && !host.hasPrefix("[") { host = "[\(host)]" }
        let port = components.port
        let standard = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
        return "\(scheme)://\(host)" + (port == nil || standard ? "" : ":\(port!)")
    }
    public static func validModelID(_ value: String) -> Bool {
        value.utf16.count <= 128 && matches(value, "\\A[A-Za-z0-9][A-Za-z0-9._:/@+\\-]*\\z")
    }
    public static func model(_ value: Any?) throws -> String {
        let result = try string(value, maximumUTF16: 128)
        guard validModelID(result) else { throw NativeFailure(status: 400, message: "模型名称无效。") }
        return result
    }
    public static func apiKey(_ value: Any?) throws -> String {
        let result = try string(value, maximumUTF16: 4096)
        guard result.unicodeScalars.allSatisfy({ (0x21...0x7e).contains($0.value) }) else {
            throw NativeFailure(status: 400, message: "API Key 格式无效。")
        }
        return result
    }
    public static func requireFields(_ payload: [String: Any], allowed: Set<String>) throws {
        guard Set(payload.keys).isSubset(of: allowed) else { throw NativeFailure(status: 400, message: "请求字段无效。") }
    }
    public static func messages(_ value: Any?) throws -> [[String: String]] {
        guard let source = value as? [Any], (1...26).contains(source.count) else { throw NativeFailure(status: 400, message: "对话过长或缺少当前问题。") }
        var result = [[String: String]]()
        var totalBytes = 0
        for item in source {
            guard let message = item as? [String: Any], let role = message["role"] as? String, ["system", "user", "assistant"].contains(role) else {
                throw NativeFailure(status: 400, message: "消息格式或角色无效。")
            }
            let content = try string(message["content"], maximumUTF16: 65536, trim: false)
            totalBytes += content.utf8.count
            guard totalBytes <= 128 * 1024 else { throw NativeFailure(status: 413, message: "对话内容过大。") }
            result.append(["role": role, "content": content])
        }
        guard result.last?["role"] == "user" else { throw NativeFailure(status: 400, message: "缺少当前用户问题。") }
        return result
    }
    public static func chatBody(config: AIConfig, payload: [String: Any]) throws -> [String: Any] {
        let model = try self.model(config.model)
        let base = try baseURL(config.baseURL)
        let cap = try maxTokens(config.maxTokens)
        let entries = try messages(payload["messages"])
        let id = String(model.split(separator: "/", omittingEmptySubsequences: false).last ?? "").lowercased()
        let parts = id.split(separator: "-", omittingEmptySubsequences: false)
        var generation = 0
        if parts.first == "gpt", parts.count >= 2 {
            let digits = parts[1].prefix(while: { $0.isASCII && $0.isNumber })
            if !digits.isEmpty && (digits.count == parts[1].count || parts[1].dropFirst(digits.count).first == ".") { generation = Int(digits) ?? Int.max }
        }
        let modern = generation >= 5 || matches(id, "\\Ao[1-9][0-9]*(?:[.-].*)?\\z")
        var body: [String: Any] = ["model": model, "stream": true, "messages": entries, modern ? "max_completion_tokens" : "max_tokens": cap]
        let destinationOrigin = try origin(base)
        if generation == 6 && destinationOrigin == "https://api.openai.com" { body["reasoning_effort"] = "low" }
        return body
    }
    public static func modelIDs(data: Data, apiKey: String) throws -> [String] {
        guard data.count <= maximumModelsBytes else { throw NativeFailure(status: 502, message: "模型列表响应过大，也可以手动填写模型名称。") }
        guard !apiKey.isEmpty else { throw NativeFailure(status: 503, message: "请先配置 API Key。") }
        guard let value = try? JSONSerialization.jsonObject(with: data), let object = value as? [String: Any], let entries = object["data"] as? [Any] else {
            throw NativeFailure(status: 502, message: "模型列表 JSON 格式无效，也可以手动填写模型名称。")
        }
        let ids = Set(entries.compactMap { entry -> String? in
            guard let item = entry as? [String: Any], let id = item["id"] as? String,
                  validModelID(id), !id.contains(apiKey) else { return nil }
            return id
        })
        guard !ids.isEmpty else { throw NativeFailure(status: 502, message: "未检测到可用模型，也可以手动填写模型名称。") }
        return Array(ids.sorted { left, right in
            let order = left.compare(right, options: [.numeric, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
            return order == .orderedSame ? left < right : order == .orderedAscending
        }.prefix(2000))
    }
    public static func upstreamFailure(status: Int, models: Bool) -> NativeFailure {
        let text: String
        switch status {
        case 401, 403: text = "AI 服务认证失败，请检查 API Key、模型权限和组织验证。"
        case 429: text = "AI 服务限流或账户额度不足，请稍后重试并检查账单。"
        case 404, 405, 501: text = models ? "服务不支持模型列表接口。" : "未找到聊天接口或模型，请检查 API 地址与模型权限。"
        case 300..<400: text = "AI 服务发生重定向，已为保护密钥拒绝转发；请填写最终 API 地址。"
        case 400: text = "AI 服务拒绝请求参数，请检查模型与接口兼容性。"
        default: text = "AI 上游服务响应异常，请稍后重试。"
        }
        return NativeFailure(status: status == 429 ? 429 : 502, message: text + "（HTTP \(status)）" + (models ? "也可以手动填写模型名称。" : ""))
    }
}
