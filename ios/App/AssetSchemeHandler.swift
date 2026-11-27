import Foundation
import WebKit

/// One explicit local source, with no percent-decoding, relative traversal, ports or aliases.
enum LocalOrigin {
    static let scheme = "ziwei-local"
    static let host = "app"
    static let startURL = URL(string: "ziwei-local://app/chart")!
    static let pages: Set<String> = ["/", "/chart", "/ai-settings"]
    static let contentSecurityPolicy = "default-src 'none'; script-src ziwei-local://app; style-src ziwei-local://app 'unsafe-inline'; img-src ziwei-local://app data:; font-src ziwei-local://app; connect-src 'none'; frame-src 'none'; child-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"

    static func path(_ url: URL?) -> String? {
        guard let url = url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.scheme?.lowercased() == scheme, parts.host?.lowercased() == host,
            parts.user == nil, parts.password == nil, parts.port == nil,
            parts.query == nil, parts.fragment == nil else { return nil }
        let path = parts.percentEncodedPath
        guard !path.contains("%"), !path.contains("\\"), !path.contains(".."), path.hasPrefix("/") else { return nil }
        return path
    }
    static func isMainPage(_ url: URL?) -> Bool {
        guard let path = path(url) else { return false }
        return pages.contains(path)
    }
}

final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    private struct Resource { let name: String; let mime: String }
    private let root: URL
    private let lock = NSRecursiveLock()
    private var active: [ObjectIdentifier: UUID] = [:]
    private static let resources: [String: Resource] = [
        "/": Resource(name: "index.html", mime: "text/html; charset=utf-8"),
        "/chart": Resource(name: "index.html", mime: "text/html; charset=utf-8"),
        "/ai-settings": Resource(name: "index.html", mime: "text/html; charset=utf-8"),
        "/index.html": Resource(name: "index.html", mime: "text/html; charset=utf-8"),
        "/app.js": Resource(name: "app.js", mime: "application/javascript; charset=utf-8"),
        "/app.css": Resource(name: "app.css", mime: "text/css; charset=utf-8"),
        "/notices.txt": Resource(name: "notices.txt", mime: "text/plain; charset=utf-8"),
        "/build-info.json": Resource(name: "build-info.json", mime: "application/json; charset=utf-8")
    ]

    init(root: URL) { self.root = root.standardizedFileURL; super.init() }

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let identity = ObjectIdentifier(urlSchemeTask as AnyObject)
        let token = UUID()
        lock.lock(); active[identity] = token; lock.unlock()
        let request = urlSchemeTask.request
        guard request.httpMethod == nil || request.httpMethod == "GET",
            let path = LocalOrigin.path(request.url), let resource = Self.resources[path], let url = request.url else {
            finishFailure(urlSchemeTask, identity: identity, token: token); return
        }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self = self else { return }
            do {
                let file = self.root.appendingPathComponent(resource.name, isDirectory: false)
                let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
                guard attributes[.type] as? FileAttributeType == .typeRegular,
                    ((attributes[.size] as? NSNumber)?.intValue ?? Int.max) <= 16 * 1024 * 1024 else {
                    self.finishFailure(urlSchemeTask, identity: identity, token: token); return
                }
                var data = try Data(contentsOf: file)
                if resource.name == "index.html" {
                    guard var html = String(data: data, encoding: .utf8), let head = html.range(of: "<head>", options: .caseInsensitive) else {
                        self.finishFailure(urlSchemeTask, identity: identity, token: token); return
                    }
                    // Defense in depth even if an exported index accidentally omits its own CSP.
                    let policy = "<meta http-equiv=\"Content-Security-Policy\" content=\"\(LocalOrigin.contentSecurityPolicy)\">"
                    html.insert(contentsOf: policy, at: head.upperBound)
                    guard let encoded = html.data(using: .utf8) else { self.finishFailure(urlSchemeTask, identity: identity, token: token); return }
                    data = encoded
                }
                guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
                    "Content-Type": resource.mime, "Content-Length": String(data.count), "Cache-Control": "no-store",
                    "Content-Security-Policy": LocalOrigin.contentSecurityPolicy, "X-Content-Type-Options": "nosniff"
                ]) else { self.finishFailure(urlSchemeTask, identity: identity, token: token); return }
                self.finishSuccess(urlSchemeTask, identity: identity, token: token, response: response, data: data)
            } catch { self.finishFailure(urlSchemeTask, identity: identity, token: token) }
        }
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        // Same lock as callbacks: after stop returns, no callback can be emitted for this token.
        lock.lock(); active.removeValue(forKey: ObjectIdentifier(urlSchemeTask as AnyObject)); lock.unlock()
    }
    func cancelAll() { lock.lock(); active.removeAll(); lock.unlock() }

    private func finishSuccess(_ task: WKURLSchemeTask, identity: ObjectIdentifier, token: UUID, response: URLResponse, data: Data) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            guard self.active[identity] == token else { return }
            task.didReceive(response)
            guard self.active[identity] == token else { return }
            task.didReceive(data)
            guard self.active[identity] == token else { return }
            self.active.removeValue(forKey: identity)
            task.didFinish()
        }
    }
    private func finishFailure(_ task: WKURLSchemeTask, identity: ObjectIdentifier, token: UUID) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            self.lock.lock(); defer { self.lock.unlock() }
            guard self.active[identity] == token else { return }
            self.active.removeValue(forKey: identity)
            task.didFailWithError(NSError(domain: "Ziwei.LocalAssets", code: 1,
                userInfo: [NSLocalizedDescriptionKey: "本机页面资源不可用，请重新打开应用。 "]))
        }
    }
}
