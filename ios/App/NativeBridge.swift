import Foundation
import UIKit
import WebKit
import ZiweiCore

/// WKUserContentController owns this proxy, never the bridge/controller themselves.
final class WeakBridgeMessageHandler: NSObject, WKScriptMessageHandler {
    weak var bridge: NativeBridge?
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        bridge?.receive(message)
    }
}

/// Serializes state transitions and callback enqueueing even when URLSession and deadlines race.
final class BridgeJob: NativeOperation {
    let id: String
    let token: UUID
    private let lock = NSRecursiveLock()
    private let emit: ([String: Any]) -> Void
    private let completed: () -> Void
    private var tasks: [URLSessionTask] = []
    private var deadline: DispatchWorkItem?
    private var cancelled = false
    private var finished = false
    private var hasHeaders = false
    private var eventStream = false
    private var bytes = 0

    init(id: String, token: UUID = UUID(), emit: @escaping ([String: Any]) -> Void, completed: @escaping () -> Void) {
        self.id = id; self.token = token; self.emit = emit; self.completed = completed
    }
    var isCancelled: Bool { lock.lock(); defer { lock.unlock() }; return cancelled || finished }
    func attach(_ task: URLSessionTask) {
        lock.lock(); defer { lock.unlock() }
        if cancelled || finished { task.cancel() } else { tasks.append(task) }
    }
    func setDeadline(seconds: TimeInterval) {
        lock.lock(); defer { lock.unlock() }
        guard !cancelled && !finished else { return }
        deadline?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.fail(NativeFailure(status: 504, message: "请求超时。")) }
        deadline = work
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + seconds, execute: work)
    }
    func headers(status: Int, contentType: String) {
        lock.lock(); defer { lock.unlock() }
        guard !finished && !cancelled else { return }
        guard !hasHeaders, (200...599).contains(status), !contentType.contains("\r"), !contentType.contains("\n"), contentType.utf8.count <= 256 else {
            fail(NativeFailure(status: 502, message: "响应格式错误。")); return
        }
        hasHeaders = true; eventStream = contentType.lowercased().contains("text/event-stream")
        emit(["id": id, "type": "headers", "status": status, "contentType": contentType])
    }
    func chunk(_ text: String) {
        lock.lock(); defer { lock.unlock() }
        guard !finished && !cancelled else { return }
        bytes += text.utf8.count
        guard hasHeaders, text.utf8.count <= 256 * 1024, bytes <= 2 * 1024 * 1024 else {
            fail(NativeFailure(status: 502, message: "响应内容无效。")); return
        }
        emit(["id": id, "type": "chunk", "body": text])
    }
    func end() {
        lock.lock(); defer { lock.unlock() }
        guard !finished && !cancelled else { return }
        guard hasHeaders else { fail(NativeFailure(status: 502, message: "响应内容无效。")); return }
        emit(["id": id, "type": "end"])
        finish(cancel: true)
    }
    func fail(_ failure: NativeFailure) {
        lock.lock(); defer { lock.unlock() }
        guard !finished && !cancelled else { return }
        let status = (400...599).contains(failure.status) ? failure.status : 500
        // Only exact Core hints (or one bounded, reconstructed token-cap hint) may pass through.
        let message = Self.safeMessage(failure)
        if !hasHeaders {
            hasHeaders = true
            emit(["id": id, "type": "headers", "status": status, "contentType": "application/json; charset=utf-8"])
            emit(["id": id, "type": "chunk", "body": Self.json(["error": message])])
        } else if eventStream {
            emit(["id": id, "type": "chunk", "body": "data: \(Self.json(["error": message]))\n\ndata: [DONE]\n\n"])
        } else {
            emit(["id": id, "type": "chunk", "body": Self.json(["error": message])])
        }
        emit(["id": id, "type": "end"])
        finish(cancel: true)
    }
    func cancel() {
        lock.lock(); defer { lock.unlock() }
        guard !finished else { return }
        cancelled = true
        finish(cancel: true) // The adapter has already rejected/cancelled; no old-page callback.
    }
    private func finish(cancel: Bool) {
        guard !finished else { return }
        finished = true; deadline?.cancel(); deadline = nil
        let attached = tasks; tasks.removeAll()
        if cancel { attached.forEach { $0.cancel() } }
        completed()
    }
    private static func json(_ value: [String: String]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: value), let text = String(data: data, encoding: .utf8) else { return "{\"error\":\"服务暂时不可用。\"}" }
        return text
    }
    private static func safeMessage(_ failure: NativeFailure) -> String {
        if failure.status == 502 && failure.message.utf8.count <= 512 {
            let hints: Set<String> = [
                "AI 服务安全策略终止了本次解读，请调整问题后手动重试。",
                "模型没有返回可见解读内容，请调整问题或模型后手动重试。",
                "AI 解读连接中断，未收到完整结束标记，请稍后重试。"
            ]
            if hints.contains(failure.message) { return failure.message }
            if let text = failure.message.split(separator: " ").dropFirst().first,
                let cap = Int(text), (256...16384).contains(cap) {
                let hint = "已达到本次 \(cap) token 上限；可在 AI 设置调整生成上限，或缩小提问范围。"
                if failure.message == hint { return hint }
            }
        }
        return safeMessage(failure.status)
    }
    private static func safeMessage(_ status: Int) -> String {
        switch status {
        case 400, 415, 422: return "请求内容无效，请检查输入。"
        case 401: return "AI 服务授权失败，请检查 API Key。"
        case 403: return "AI 服务拒绝访问，请检查地址与权限。"
        case 404: return "AI 接口不存在，请检查 API 地址。"
        case 413: return "请求内容过大，请缩短问题。"
        case 429: return "当前请求较多，请稍后重试。"
        case 499: return "请求已取消。"
        case 503: return "AI 服务尚未配置或暂时不可用，请检查设置。"
        case 504: return "请求超时，请稍后重试。"
        case 502: return "AI 连接或响应中断，请检查设置后重试。"
        default: return "本机服务暂时不可用，请稍后重试。"
        }
    }
}

/// All map/epoch/UI work stays on main; each BridgeJob independently protects URLSession callbacks.
final class NativeBridge {
    private weak var webView: WKWebView?
    private let store: ConfigStore
    private let ai: NativeAI
    private var jobs: [String: BridgeJob] = [:]
    private var usedIDs = Set<String>()
    private var epoch: UInt64 = 0
    private var alive = true
    private let workQueue = DispatchQueue(label: "org.local.ziweidoushu.bridge", qos: .userInitiated, attributes: .concurrent)

    init(webView: WKWebView, store: ConfigStore) {
        self.webView = webView; self.store = store; self.ai = NativeAI(store: store)
    }
    static func trusted(frame: WKFrameInfo, webView: WKWebView) -> Bool {
        frame.isMainFrame && LocalOrigin.isMainPage(frame.request.url) && LocalOrigin.isMainPage(webView.url)
            && frame.request.url?.absoluteString == webView.url?.absoluteString
    }
    func receive(_ message: WKScriptMessage) {
        if !Thread.isMainThread { DispatchQueue.main.async { [weak self] in self?.receive(message) }; return }
        guard alive, let webView = webView, message.name == "ziweinative", message.webView === webView,
            Self.trusted(frame: message.frameInfo, webView: webView),
            let body = message.body as? [String: Any], let kind = body["kind"] as? String else { return }
        switch kind {
        case "appearance":
            guard Set(body.keys) == Set(["kind", "value"]), let value = body["value"] as? String,
                ["system", "light", "dark"].contains(value) else { return }
            webView.overrideUserInterfaceStyle = value == "dark" ? .dark : value == "light" ? .light : .unspecified
            webView.window?.overrideUserInterfaceStyle = webView.overrideUserInterfaceStyle
        case "haptic":
            guard Set(body.keys) == Set(["kind", "value"]), let value = body["value"] as? String else { return }
            switch value {
            case "selection": UISelectionFeedbackGenerator().selectionChanged()
            case "impact": UIImpactFeedbackGenerator(style: .light).impactOccurred()
            case "success": UINotificationFeedbackGenerator().notificationOccurred(.success)
            default: break
            }
        case "cancel":
            guard Set(body.keys) == Set(["kind", "id"]), let id = body["id"] as? String, Self.validID(id) else { return }
            jobs[id]?.cancel()
        case "request":
            guard Set(body.keys) == Set(["kind", "id", "action", "payload"]),
                let id = body["id"] as? String, Self.validID(id),
                let action = body["action"] as? String, ["settings:get", "settings:save", "models", "chat"].contains(action),
                let payload = body["payload"] as? String else { return }
            request(id: id, action: action, raw: payload)
        default: break
        }
    }

    private static func validID(_ id: String) -> Bool {
        (1...64).contains(id.utf8.count) && id.range(of: "^[A-Za-z0-9_.:-]+$", options: .regularExpression) != nil
    }
    private func request(id: String, action: String, raw: String) {
        guard !usedIDs.contains(id) else { return } // Never let a duplicate clobber a live response.
        let requestEpoch = epoch
        // A bounded per-page replay set; navigation resets it. Unknown/malformed requests cannot grow it forever.
        guard usedIDs.count < 4096 else { emitFailure(id: id, status: 429, epoch: requestEpoch); return }
        usedIDs.insert(id)
        guard jobs.count < 8 else { emitFailure(id: id, status: 429, epoch: requestEpoch); return }
        let limit = action == "chat" ? 128 * 1024 : 8 * 1024
        guard raw.utf8.count <= limit, let data = raw.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: data), let payload = value as? [String: Any] else {
            emitFailure(id: id, status: raw.utf8.count > limit ? 413 : 400, epoch: requestEpoch); return
        }
        let fields = Set(payload.keys)
        let permitted: Set<String>
        switch action {
        case "settings:get": permitted = []
        case "settings:save": permitted = ["baseUrl", "model", "maxTokens", "apiKey"]
        case "models": permitted = ["baseUrl", "apiKey"]
        case "chat": permitted = ["messages"]
        default: return
        }
        guard fields.isSubset(of: permitted), action != "chat" || fields == Set(["messages"]) else {
            emitFailure(id: id, status: 400, epoch: requestEpoch); return
        }
        let jobToken = UUID()
        let job = BridgeJob(id: id, token: jobToken, emit: { [weak self] event in self?.enqueue(event, epoch: requestEpoch) }, completed: { [weak self] in
            DispatchQueue.main.async { [weak self] in
                guard let self = self, self.epoch == requestEpoch, self.jobs[id]?.token == jobToken else { return }
                self.jobs.removeValue(forKey: id)
            }
        })
        jobs[id] = job
        job.setDeadline(seconds: action == "models" ? 20 : action == "chat" ? 120 : 20)
        workQueue.async { [store = self.store, ai = self.ai] in
            guard !job.isCancelled else { return }
            if action == "settings:get" || action == "settings:save" {
                do {
                    let result: [String: Any]
                    if action == "settings:get" { result = try store.publicSettings() }
                    else { result = try store.save(payload) }
                    guard !job.isCancelled else { return }
                    let data = try JSONSerialization.data(withJSONObject: result)
                    guard let text = String(data: data, encoding: .utf8) else { throw NativeFailure(status: 500, message: "本机配置不可用。") }
                    job.headers(status: 200, contentType: "application/json; charset=utf-8"); job.chunk(text); job.end()
                } catch let failure as NativeFailure { job.fail(failure) }
                catch { job.fail(NativeFailure(status: 500, message: "本机配置不可用。")) }
            } else { ai.perform(action: action, payload: payload, operation: job) }
        }
    }
    private func emitFailure(id: String, status: Int, epoch: UInt64) {
        let job = BridgeJob(id: id, emit: { [weak self] event in self?.enqueue(event, epoch: epoch) }, completed: {})
        job.fail(NativeFailure(status: status, message: "请求无效。"))
    }
    private func enqueue(_ event: [String: Any], epoch expected: UInt64) {
        guard let data = try? JSONSerialization.data(withJSONObject: event) else { return }
        let base64 = data.base64EncodedString()
        DispatchQueue.main.async { [weak self] in
            guard let self = self, self.alive, self.epoch == expected, let webView = self.webView,
                LocalOrigin.isMainPage(webView.url) else { return }
            // Base64 has no quotes/backslashes. Never interpolate model text or secrets as JS source.
            webView.evaluateJavaScript("if(typeof window.__ziweiNativeDispatch==='function'){window.__ziweiNativeDispatch('\(base64)');}", completionHandler: nil)
        }
    }
    func invalidatePage() {
        epoch &+= 1
        let previous = Array(jobs.values); jobs.removeAll(); usedIDs.removeAll()
        previous.forEach { $0.cancel() }
    }
    func shutdown() { alive = false; invalidatePage(); webView = nil }
    deinit { jobs.values.forEach { $0.cancel() } }
}
