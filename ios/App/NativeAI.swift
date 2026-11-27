import Foundation
import ZiweiCore
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Networking is native-only, uses saved credentials for chat, and never retries or follows redirects.
final class NativeAI: @unchecked Sendable {
    private let store: ConfigStore
    private let slots = DispatchSemaphore(value: 2)
    init(store: ConfigStore) { self.store = store }

    func perform(action: String, payload: [String: Any], operation: NativeOperation) {
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            do {
                guard !operation.isCancelled else { throw NativeFailure(status: 499, message: "请求已取消。") }
                let request: URLRequest
                let mode: ResponseMode
                let timeout: TimeInterval
                if action == "models" {
                    try AIValidation.requireFields(payload, allowed: ["baseUrl", "apiKey"])
                    let base = try AIValidation.baseURL(payload["baseUrl"])
                    let key: String
                    if let supplied = payload["apiKey"], (supplied as? String) != "" {
                        key = try AIValidation.apiKey(supplied)
                    } else {
                        let saved = try store.read()
                        guard !saved.apiKey.isEmpty else { throw NativeFailure(status: 503, message: "请先填写 API Key 再检测，也可以手动填写模型名称。") }
                        let requestedOrigin = try AIValidation.origin(base)
                        let previousOrigin = try AIValidation.origin(saved.baseURL)
                        guard requestedOrigin == previousOrigin else {
                            throw NativeFailure(status: 400, message: "更换 API 服务来源时，请重新填写 API Key，也可以手动填写模型名称。")
                        }
                        key = saved.apiKey
                    }
                    request = try makeRequest(base: base, suffix: "/models", key: key, method: "GET", timeout: 20, body: nil)
                    mode = .models(apiKey: key); timeout = 20
                } else if action == "chat" {
                    let config = try store.read()
                    guard !config.apiKey.isEmpty else { throw NativeFailure(status: 503, message: "尚未配置 AI 服务，请先在 AI 设置填写 API Key。") }
                    let body = try AIValidation.chatBody(config: config, payload: payload)
                    let encoded = try JSONSerialization.data(withJSONObject: body)
                    request = try makeRequest(base: config.baseURL, suffix: "/chat/completions", key: config.apiKey, method: "POST", timeout: 120, body: encoded)
                    mode = .chat(maxTokens: config.maxTokens); timeout = 120
                } else { throw NativeFailure(status: 400, message: "不支持的 AI 操作。") }
                guard !operation.isCancelled else { throw NativeFailure(status: 499, message: "请求已取消。") }
                guard slots.wait(timeout: .now()) == .success else {
                    throw NativeFailure(status: 429, message: "当前 AI 请求较多，请稍后重试。")
                }
                let reserved = slots
                let delegate = RequestDelegate(mode: mode, timeout: timeout, operation: operation, release: { reserved.signal() })
                delegate.start(request)
            } catch let failure as NativeFailure { operation.fail(failure) }
            catch { operation.fail(NativeFailure(status: 502, message: "AI 请求未能建立，请检查本机设置后手动重试。")) }
        }
    }
    private func makeRequest(base: String, suffix: String, key: String, method: String, timeout: TimeInterval, body: Data?) throws -> URLRequest {
        let validated = try AIValidation.baseURL(base)
        let credential = try AIValidation.apiKey(key)
        guard let url = URL(string: validated + suffix) else { throw NativeFailure(status: 400, message: "API 地址无效。") }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method; request.httpBody = body
        request.setValue("Bearer \(credential)", forHTTPHeaderField: "Authorization")
        request.setValue(method == "POST" ? "text/event-stream" : "application/json", forHTTPHeaderField: "Accept")
        if body != nil { request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type") }
        return request
    }
}

private enum ResponseMode {
    case models(apiKey: String)
    case chat(maxTokens: Int)
    var models: Bool { if case .models = self { return true }; return false }
}

/// One ephemeral session per request. Delegate callbacks and watchdog events share one serial queue;
/// cleanup is idempotent and always releases the global slot, including cancellation before headers.
private final class RequestDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let mode: ResponseMode
    private let timeout: TimeInterval
    private let operation: NativeOperation
    private let releaseSlot: () -> Void
    private let callbackQueue: OperationQueue = {
        let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1; queue.qualityOfService = .userInitiated; return queue
    }()
    private var session: URLSession?
    private var task: URLSessionDataTask?
    private var watchdog: DispatchSourceTimer?
    private var parser: SSETransformer?
    private var modelData = Data()
    private let finishLock = NSLock()
    private var finished = false

    init(mode: ResponseMode, timeout: TimeInterval, operation: NativeOperation, release: @escaping () -> Void) {
        self.mode = mode; self.timeout = timeout; self.operation = operation; self.releaseSlot = release
    }
    func start(_ request: URLRequest) {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.httpCookieStorage = nil; configuration.httpShouldSetCookies = false; configuration.urlCredentialStorage = nil
        configuration.waitsForConnectivity = false
        configuration.timeoutIntervalForRequest = timeout; configuration.timeoutIntervalForResource = timeout
        configuration.httpMaximumConnectionsPerHost = 2
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: callbackQueue)
        self.session = session
        let task = session.dataTask(with: request); self.task = task
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + timeout)
        timer.setEventHandler { [weak self] in
            self?.callbackQueue.addOperation { [weak self] in self?.failTimeout() }
        }
        watchdog = timer; timer.resume()
        operation.attach(task)
        if operation.isCancelled {
            finish(failure: NativeFailure(status: 499, message: "请求已取消。")); return
        }
        task.resume()
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
        finish(failure: AIValidation.upstreamFailure(status: response.statusCode, models: mode.models))
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard !isFinished else { completionHandler(.cancel); return }
        guard !operation.isCancelled else {
            completionHandler(.cancel); finish(failure: NativeFailure(status: 499, message: "请求已取消。")); return
        }
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel); finish(failure: NativeFailure(status: 502, message: "AI 服务响应格式无效。")); return
        }
        guard (200...299).contains(http.statusCode) else {
            completionHandler(.cancel); finish(failure: AIValidation.upstreamFailure(status: http.statusCode, models: mode.models)); return
        }
        let media = (http.value(forHTTPHeaderField: "Content-Type") ?? "").components(separatedBy: ";")[0].trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        do {
            switch mode {
            case .models:
                guard media == "application/json" else { throw NativeFailure(status: 502, message: "模型列表不是 JSON，也可以手动填写模型名称。") }
                guard http.expectedContentLength <= Int64(AIValidation.maximumModelsBytes) else { throw NativeFailure(status: 502, message: "模型列表响应过大，也可以手动填写模型名称。") }
            case .chat(let cap):
                guard media == "text/event-stream" else { throw NativeFailure(status: 502, message: "AI 服务未返回流式响应，请检查接口兼容性。") }
                parser = try SSETransformer(maxTokens: cap)
                operation.headers(status: 200, contentType: "text/event-stream; charset=utf-8")
            }
            completionHandler(.allow)
        } catch let failure as NativeFailure { completionHandler(.cancel); finish(failure: failure) }
        catch { completionHandler(.cancel); finish(failure: NativeFailure(status: 502, message: "AI 服务响应无效，请手动重试。")) }
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !isFinished else { return }
        guard !operation.isCancelled else { finish(failure: NativeFailure(status: 499, message: "请求已取消。")); return }
        do {
            switch mode {
            case .models:
                guard data.count <= AIValidation.maximumModelsBytes - modelData.count else { throw NativeFailure(status: 502, message: "模型列表响应过大，也可以手动填写模型名称。") }
                modelData.append(data)
            case .chat:
                guard let parser else { throw NativeFailure(status: 502, message: "AI 流式响应缺少有效响应头。") }
                try parser.append(data, onDelta: { [operation = self.operation] in if !operation.isCancelled { operation.chunk($0) } })
                if parser.hasDone { try completeChat(parser) }
            }
        } catch let failure as NativeFailure { finish(failure: failure) }
        catch { finish(failure: NativeFailure(status: 502, message: "AI 解读中断，请检查配置后手动重试。")) }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard !isFinished else { return }
        if operation.isCancelled { finish(failure: NativeFailure(status: 499, message: "请求已取消。")); return }
        if let error {
            if (error as? URLError)?.code == .timedOut { failTimeout() }
            else { finish(failure: NativeFailure(status: 502, message: mode.models ? "模型检测连接中断，也可以手动填写模型名称。" : "AI 连接或解读中断，请检查网络、证书和设置后手动重试。")) }
            return
        }
        do {
            switch mode {
            case .models(let key):
                let ids = try AIValidation.modelIDs(data: modelData, apiKey: key)
                let data = try JSONSerialization.data(withJSONObject: ["models": ids], options: [.sortedKeys])
                guard let text = String(data: data, encoding: .utf8) else { throw NativeFailure(status: 502, message: "模型列表无法编码。") }
                finish(json: text)
            case .chat:
                guard let parser else { throw NativeFailure(status: 502, message: "AI 服务缺少有效响应头。") }
                try completeChat(parser)
            }
        } catch let failure as NativeFailure { finish(failure: failure) }
        catch { finish(failure: NativeFailure(status: 502, message: "AI 服务响应未完成，请手动重试。")) }
    }
    private func completeChat(_ parser: SSETransformer) throws {
        guard !operation.isCancelled else { throw NativeFailure(status: 499, message: "请求已取消。") }
        let end = try parser.finish(onDelta: { [operation = self.operation] in if !operation.isCancelled { operation.chunk($0) } })
        finish(chatEnd: end)
    }
    private var isFinished: Bool { finishLock.lock(); defer { finishLock.unlock() }; return finished }
    private func failTimeout() {
        finish(failure: NativeFailure(status: 504, message: mode.models ? "模型检测超时，也可以手动填写模型名称。" : "AI 解读超时，请稍后手动重试。"))
    }
    private func finish(failure: NativeFailure? = nil, json: String? = nil, chatEnd: String? = nil) {
        finishLock.lock()
        guard !finished else { finishLock.unlock(); return }
        finished = true; finishLock.unlock()
        watchdog?.cancel(); watchdog = nil
        defer {
            task?.cancel(); task = nil
            session?.invalidateAndCancel(); session = nil
            parser = nil; modelData.removeAll(keepingCapacity: false)
            releaseSlot()
        }
        if let failure { operation.fail(failure) }
        else if operation.isCancelled { operation.fail(NativeFailure(status: 499, message: "请求已取消。")) }
        else if let json {
            operation.headers(status: 200, contentType: "application/json; charset=utf-8")
            operation.chunk(json); operation.end()
        } else if let chatEnd {
            if !chatEnd.isEmpty { operation.chunk(chatEnd) }
            operation.end()
        }
    }
}
