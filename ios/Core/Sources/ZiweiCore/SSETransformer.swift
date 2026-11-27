import Foundation

/** Byte-oriented SSE parsing preserves UTF-8 fragments without ever exposing provider errors or reasoning. */
public final class SSETransformer {
    public static let maximumEventBytes = 64 * 1024
    public static let maximumLineBytes = 128 * 1024
    public static let maximumOutputUTF16 = 256000
    private let maxTokens: Int
    private var line = Data()
    private var eventData = [String]()
    private var eventBytes = 0
    private var afterCR = false
    private var outputSize = 0
    private var visibleOutput = false
    private var doneDelivered = false
    public private(set) var hasDone = false

    public init(maxTokens: Int = AIValidation.defaultMaxTokens) throws { self.maxTokens = try AIValidation.maxTokens(maxTokens) }

    public func append(_ bytes: Data, onDelta: (String) -> Void) throws {
        for byte in bytes {
            if hasDone { break }
            switch byte {
            case 13:
                try processLine(onDelta: onDelta); afterCR = true
            case 10:
                if !afterCR { try processLine(onDelta: onDelta) }
                afterCR = false
            default:
                afterCR = false; line.append(byte)
                guard line.count <= Self.maximumLineBytes else { throw NativeFailure(status: 502, message: "AI 响应缓冲过大，解读已中断。") }
            }
        }
    }
    /// The caller sends this marker only after successful validation. Errors/cancellation must call fail, never this method.
    public func finish(onDelta: (String) -> Void = { _ in }) throws -> String {
        if !hasDone && !line.isEmpty { try processLine(onDelta: onDelta) }
        if !hasDone && !eventData.isEmpty { try processEvent(onDelta: onDelta) }
        guard hasDone else { throw NativeFailure(status: 502, message: "AI 解读连接中断，未收到完整结束标记，请稍后重试。") }
        guard visibleOutput else { throw NativeFailure(status: 502, message: "模型没有返回可见解读内容，请调整问题或模型后手动重试。") }
        guard !doneDelivered else { return "" }
        doneDelivered = true
        return "data: [DONE]\n\n"
    }
    private func processLine(onDelta: (String) -> Void) throws {
        guard let value = String(data: line, encoding: .utf8) else { throw NativeFailure(status: 502, message: "AI 流式响应包含无效 UTF-8，解读已中断。") }
        line.removeAll(keepingCapacity: true)
        if value.isEmpty {
            if !eventData.isEmpty { try processEvent(onDelta: onDelta) }
            return
        }
        guard value.hasPrefix("data:") else { return }
        var fragment = String(value.dropFirst(5))
        if fragment.hasPrefix(" ") { fragment.removeFirst() }
        eventBytes += fragment.utf8.count + (eventData.isEmpty ? 0 : 1)
        guard eventBytes <= Self.maximumEventBytes else { throw NativeFailure(status: 502, message: "AI 响应事件过大，解读已中断。") }
        eventData.append(fragment)
    }
    private func processEvent(onDelta: (String) -> Void) throws {
        let event = eventData.joined(separator: "\n")
        eventData.removeAll(keepingCapacity: true); eventBytes = 0
        if event == "[DONE]" { hasDone = true; return }
        guard let data = event.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data), let object = value as? [String: Any] else {
            throw NativeFailure(status: 502, message: "AI 流式响应格式无效，请稍后重试。")
        }
        guard object["error"] == nil else { throw NativeFailure(status: 502, message: "AI 服务流式响应异常，请稍后重试。") }
        guard let rawChoices = object["choices"], !(rawChoices is NSNull) else { return }
        guard let choices = rawChoices as? [Any] else { throw NativeFailure(status: 502, message: "AI 流式响应格式无效，请稍后重试。") }
        guard let first = choices.first else { return }
        guard let choice = first as? [String: Any] else { throw NativeFailure(status: 502, message: "AI 流式响应格式无效，请稍后重试。") }
        if let rawDelta = choice["delta"], !(rawDelta is NSNull) {
            guard let delta = rawDelta as? [String: Any] else { throw NativeFailure(status: 502, message: "AI 流式响应格式无效，请稍后重试。") }
            // Deliberately ignore reasoning_content, reasoning, tool_calls and all other hidden fields.
            if let rawContent = delta["content"], !(rawContent is NSNull) {
                guard let content = rawContent as? String else { throw NativeFailure(status: 502, message: "AI 流式响应格式无效，请稍后重试。") }
                outputSize += content.utf16.count
                guard outputSize <= Self.maximumOutputUTF16 else { throw NativeFailure(status: 502, message: "AI 解读输出过长，已安全停止。") }
                if !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { visibleOutput = true }
                if !content.isEmpty {
                    let converted: [String: Any] = ["delta": ["text": content]]
                    guard let json = try? JSONSerialization.data(withJSONObject: converted, options: [.sortedKeys]), let string = String(data: json, encoding: .utf8) else {
                        throw NativeFailure(status: 502, message: "AI 流式响应转换失败。")
                    }
                    onDelta("data: \(string)\n\n")
                }
            }
        }
        switch choice["finish_reason"] as? String {
        case "length": throw NativeFailure(status: 502, message: "已达到本次 \(maxTokens) token 上限；可在 AI 设置调整生成上限，或缩小提问范围。")
        case "content_filter": throw NativeFailure(status: 502, message: "AI 服务安全策略终止了本次解读，请调整问题后手动重试。")
        default: break
        }
    }
}
