import Foundation
import UIKit
import WebKit
import SafariServices

/// Local packaged UI only. Provider traffic is exclusively owned by NativeAI, never WK networking.
final class WebContainer: UIViewController, WKNavigationDelegate, WKUIDelegate {
    private var webView: WKWebView?
    private var bridge: NativeBridge?
    private var schemeHandler: AssetSchemeHandler?
    private var store: LocalStore?
    private var messageProxy: WeakBridgeMessageHandler?
    private var errorView: UIView?
    private var loading: UIActivityIndicatorView?
    private var externalConfirmationVisible = false

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        openLocalApp()
    }
    override var preferredStatusBarStyle: UIStatusBarStyle { .default }

    @objc private func openLocalApp() {
        tearDown()
        errorView?.removeFromSuperview(); errorView = nil
        var initializationStage = "native-initialization-failed"
        do {
            let directory = try Self.applicationDirectory()
            initializationStage = "local-store-initialization-failed"
            let local = try LocalStore(directory: directory)
            initializationStage = "keychain-initialization-failed"
            let config = try ConfigStore(directory: directory)
            initializationStage = "bootstrap-resource-missing"
            guard let resourceRoot = Bundle.main.resourceURL else { throw LocalStore.Failure.unavailable }
            let webRoot = resourceRoot.appendingPathComponent("Web", isDirectory: true)
            guard let bootstrapURL = Bundle.main.url(forResource: "web-bootstrap", withExtension: "js"),
                let source = try? String(contentsOf: bootstrapURL, encoding: .utf8) else { throw LocalStore.Failure.unavailable }
            let configuration = WKWebViewConfiguration()
            configuration.websiteDataStore = .default()
            configuration.allowsInlineMediaPlayback = false
            configuration.mediaTypesRequiringUserActionForPlayback = .all
            configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
            configuration.defaultWebpagePreferences.allowsContentJavaScript = true
            let handler = AssetSchemeHandler(root: webRoot)
            configuration.setURLSchemeHandler(handler, forURLScheme: LocalOrigin.scheme)
            configuration.userContentController.addUserScript(WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true))
            let proxy = WeakBridgeMessageHandler()
            configuration.userContentController.add(proxy, name: "ziweinative")
            let web = WKWebView(frame: .zero, configuration: configuration)
            if #available(iOS 16.4, *) { web.isInspectable = false }
            web.navigationDelegate = self; web.uiDelegate = self
            web.allowsLinkPreview = false; web.allowsBackForwardNavigationGestures = false
            web.scrollView.contentInsetAdjustmentBehavior = .never
            web.isOpaque = false; web.backgroundColor = .systemBackground
            web.scrollView.backgroundColor = .systemBackground
            web.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(web)
            view.keyboardLayoutGuide.followsUndockedKeyboard = false
            NSLayoutConstraint.activate([
                web.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
                web.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
                web.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
                web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
            ])
            let native = NativeBridge(webView: web, store: config)
            proxy.bridge = native
            webView = web; bridge = native; schemeHandler = handler; store = local; messageProxy = proxy
            let indicator = UIActivityIndicatorView(style: .medium)
            indicator.translatesAutoresizingMaskIntoConstraints = false
            indicator.accessibilityLabel = "正在打开本机命盘"
            view.addSubview(indicator)
            NSLayoutConstraint.activate([indicator.centerXAnchor.constraint(equalTo: view.centerXAnchor), indicator.centerYAnchor.constraint(equalTo: view.centerYAnchor)])
            loading = indicator; indicator.startAnimating()
            web.load(URLRequest(url: LocalOrigin.startURL, cachePolicy: .reloadIgnoringLocalCacheData))
        } catch { showStaticError(reason: initializationStage) }
    }

    static func applicationDirectory() throws -> URL {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { throw LocalStore.Failure.unavailable }
        return support.appendingPathComponent("Ziwei", isDirectory: true)
    }
    private func tearDown() {
        bridge?.shutdown()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "ziweinative")
        webView?.configuration.userContentController.removeAllUserScripts()
        webView?.navigationDelegate = nil; webView?.uiDelegate = nil
        webView?.stopLoading(); schemeHandler?.cancelAll()
        webView?.removeFromSuperview(); loading?.removeFromSuperview()
        bridge = nil; webView = nil; schemeHandler = nil; store = nil; messageProxy = nil; loading = nil
    }
    private func showStaticError(reason: String = "native-initialization-failed") {
        tearDown()
        guard errorView == nil else { return }
        let title = UILabel()
        title.text = "无法打开本机资料"
        title.font = .preferredFont(forTextStyle: .title2); title.adjustsFontForContentSizeCategory = true
        title.textAlignment = .center; title.numberOfLines = 0
        let detail = UILabel()
        detail.text = "请保留应用数据并稍后重试。已有存盘不会被自动清除或重置。"
        detail.font = .preferredFont(forTextStyle: .body); detail.adjustsFontForContentSizeCategory = true
        detail.textColor = .secondaryLabel; detail.textAlignment = .center; detail.numberOfLines = 0
        let retry = UIButton(type: .system)
        retry.setTitle("重试", for: .normal); retry.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        retry.addTarget(self, action: #selector(openLocalApp), for: .touchUpInside)
        retry.heightAnchor.constraint(greaterThanOrEqualToConstant: 48).isActive = true
        let stack = UIStackView(arrangedSubviews: [title, detail, retry])
        stack.axis = .vertical; stack.spacing = 20; stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 28), stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -28), stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor)])
        errorView = stack
        #if DEBUG
        reportSmokeFailureIfNeeded(reason: reason)
        #endif
    }
    deinit {
        bridge?.shutdown()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "ziweinative")
        schemeHandler?.cancelAll()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if navigationAction.targetFrame?.isMainFrame == true && LocalOrigin.isMainPage(url) {
            decisionHandler(.allow); return
        }
        decisionHandler(.cancel)
        // A WK link classification is not sufficient proof of a human gesture. Require a native
        // confirmation button as well, so model text/JS cannot silently launch an external page.
        guard navigationAction.navigationType == .linkActivated,
            NativeBridge.trusted(frame: navigationAction.sourceFrame, webView: webView),
            let url = url, let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
            parts.scheme?.lowercased() == "https", parts.host != nil, parts.user == nil, parts.password == nil,
            url.absoluteString.utf8.count <= 2048, !externalConfirmationVisible, presentedViewController == nil else { return }
        externalConfirmationVisible = true
        let alert = UIAlertController(title: "在 Safari 中打开链接？", message: "外部网站不属于本应用，可能有自己的隐私政策。", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel, handler: { [weak self] _ in self?.externalConfirmationVisible = false }))
        alert.addAction(UIAlertAction(title: "打开", style: .default, handler: { [weak self] _ in
            guard let self = self else { return }
            self.externalConfirmationVisible = false
            self.present(SFSafariViewController(url: url), animated: true)
        }))
        present(alert, animated: true)
    }
    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.isForMainFrame && LocalOrigin.isMainPage(navigationResponse.response.url) ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { bridge?.invalidatePage() }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard LocalOrigin.isMainPage(webView.url) else { showStaticError(); return }
        loading?.stopAnimating(); loading?.removeFromSuperview(); loading = nil
        #if DEBUG
        runSmokeIfRequested(webView)
        #endif
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if (error as NSError).code != NSURLErrorCancelled { showStaticError() }
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { showStaticError() }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { showStaticError() }
    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) { completionHandler(.cancelAuthenticationChallenge, nil) }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? { nil }
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) { completionHandler() }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) { completionHandler(false) }
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }
    func webView(_ webView: WKWebView, requestDeviceOrientationAndMotionPermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, decisionHandler: @escaping (WKPermissionDecision) -> Void) { decisionHandler(.deny) }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        guard prompt == LocalStore.promptName else { completionHandler(nil); return }
        var response: [String: Any]
        if NativeBridge.trusted(frame: frame, webView: webView), self.webView === webView, let store = store,
            let text = defaultText, text.utf8.count <= 2 * 1024 * 1024,
            let data = text.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: data), let input = value as? [String: Any] {
            do { response = try store.execute(input) }
            catch let failure as LocalStore.Failure { response = ["ok": false, "error": failure.message] }
            catch { response = ["ok": false, "error": LocalStore.Failure.unavailable.message] }
        } else { response = ["ok": false, "error": LocalStore.Failure.invalid.message] }
        guard let data = try? JSONSerialization.data(withJSONObject: response), let result = String(data: data, encoding: .utf8) else { completionHandler("{\"ok\":false,\"error\":\"本机资料暂时不可用。\"}"); return }
        completionHandler(result)
    }
}

#if DEBUG
private extension WebContainer {
    var smokePhase: String? {
        let arguments = ProcessInfo.processInfo.arguments
        if arguments.contains("--ci-smoke-home") { return "home" }
        if arguments.contains("--ci-smoke-chart") { return "chart" }
        return nil
    }
    func reportSmokeFailureIfNeeded(reason: String) {
        guard let phase = smokePhase else { return }
        writeSmokeReport(phase: phase, ok: false, reason: reason)
    }
    func writeSmokeReport(phase: String, ok: Bool, reason: String? = nil) {
        guard ["home", "chart"].contains(phase), let directory = try? Self.applicationDirectory() else { return }
        let reasons: Set<String> = ["native-initialization-failed", "local-store-initialization-failed", "keychain-initialization-failed", "bootstrap-resource-missing", "viewport-compatibility-mode", "wk-check-failed", "dom-not-ready", "bridge-unavailable", "settings-check-failed", "storage-not-ready", "sample-store-not-empty", "sample-roundtrip-failed", "chart-restore-failed", "unexpected-failure"]
        var value: [String: Any] = ["ok": ok, "phase": phase]
        if !ok {
            let safeReason = reason ?? "wk-check-failed"
            value["reason"] = reasons.contains(safeReason) ? safeReason : "wk-check-failed"
        }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.sortedKeys]) else { return }
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        try? data.write(to: directory.appendingPathComponent("ci-\(phase).json"), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    func runSmokeIfRequested(_ webView: WKWebView) {
        guard let phase = smokePhase else { return }
        // Only a fictitious CI record, only in Debug with an explicit process argument.
        let script = #"""
        const fail = reason => ({ok:false,phase,reason});
        try {
          for(let i=0;i<180&&!document.querySelector('.ios-app nav');i++) await new Promise(r=>requestAnimationFrame(r));
          if(!document.querySelector('.ios-app')||!document.querySelector('nav')) return fail('dom-not-ready');
          if(window.innerWidth<360||window.innerHeight<600) return fail('viewport-compatibility-mode');
          if(!window.ZiweiNative||typeof window.__ziweiNativeDispatch!=='function') return fail('bridge-unavailable');
          if(window.__ziweiLocalStorageReady!==true) return fail('storage-not-ready');
          const response=await Promise.race([fetch('/api/ai-settings'),new Promise((_,reject)=>setTimeout(()=>reject(new Error()),5000))]);
          const config=await response.json();
          if(!response.ok||!config||typeof config!=='object'||Object.keys(config).some(k=>!['configured','baseUrl','model','maxTokens'].includes(k))) return fail('settings-check-failed');
          const key='ziwei-saved-charts-v1';
          if(phase==='home') {
            const previous=window.localStorage.getItem(key);
            if(previous!==null) {
              const existing=JSON.parse(previous);
              if(existing.version!==1||!Array.isArray(existing.records)||existing.records.some(r=>r.id!=='ci-sample-v1'||r.title!=='CI_SAMPLE')) return fail('sample-store-not-empty');
            }
            const raw={name:'CI_SAMPLE',year:'1990',month:'06',day:'15',clockHour:'08',clockMinute:'00',unknownTime:false,province:'',city:'',longitude:120,gender:'female'};
            const record={id:'ci-sample-v1',title:'CI_SAMPLE',birthInfo:{year:1990,month:6,day:15,hour:4,gender:'female',name:'CI_SAMPLE'},formData:raw,createdAt:'2026-01-01T00:00:00.000Z',updatedAt:'2026-01-01T00:00:00.000Z'};
            const text=JSON.stringify({version:1,activeId:record.id,records:[record]});
            window.localStorage.setItem(key,text);
            if(window.localStorage.getItem(key)!==text) return fail('sample-roundtrip-failed');
          } else {
            for(let i=0;i<180&&document.querySelectorAll('.ios-chart-grid .ios-palace').length!==12;i++) await new Promise(r=>requestAnimationFrame(r));
            const restored=JSON.parse(window.localStorage.getItem(key));
            if(document.querySelectorAll('.ios-chart-grid .ios-palace').length!==12||restored.activeId!=='ci-sample-v1'||restored.records[0].formData.clockHour!=='08') return fail('chart-restore-failed');
          }
          if(document.fonts) await document.fonts.ready;
          await new Promise(resolve=>setTimeout(resolve,650));
          if(phase==='chart') {
            const grid=document.querySelector('.ios-chart-grid');
            window.scrollTo({top:Math.max(0,grid.getBoundingClientRect().top+window.scrollY-76),behavior:'auto'});
          }
          await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
          return {ok:true,phase,viewport:{width:window.innerWidth,height:window.innerHeight}};
        } catch (_) { return fail('unexpected-failure'); }
        """#
        webView.callAsyncJavaScript(script, arguments: ["phase": phase], in: nil, in: .page) { [weak self] result in
            switch result {
            case .success(let output):
                let value = output as? [String: Any]
                self?.writeSmokeReport(phase: phase, ok: value?["ok"] as? Bool == true, reason: value?["reason"] as? String)
            case .failure:
                self?.writeSmokeReport(phase: phase, ok: false, reason: "wk-check-failed")
            }
        }
    }
}
#endif
