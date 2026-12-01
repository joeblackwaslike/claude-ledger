import AppKit
import WebKit
import os

let log = Logger(subsystem: "com.joeblackwaslike.ClaudeLedger", category: "spike")

enum Debug {
    static let enabled = ProcessInfo.processInfo.environment["CLAUDE_LEDGER_SPIKE_DEBUG"] == "1"
}

final class LedgerSchemeHandler: NSObject, WKURLSchemeHandler {
    let webRoot: URL
    let client: ServiceClient
    private var active = Set<ObjectIdentifier>()

    init(webRoot: URL, client: ServiceClient = ServiceClient()) {
        self.webRoot = webRoot
        self.client = client
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        active.insert(ObjectIdentifier(task))
        switch LedgerRoute.resolve(url, webRoot: webRoot) {
        case .notFound:
            finish(task, url, 404, Data("not found".utf8), "text/plain")
        case .file(let file):
            do {
                finish(task, url, 200, try Data(contentsOf: file), Self.mime(file))
            } catch {
                finish(task, url, 404, Data("missing".utf8), "text/plain")
            }
        case .socket(let path):
            let method = task.request.httpMethod ?? "GET"
            let target = url.query.map { "\(path)?\($0)" } ?? path
            let body = task.request.httpBody ?? Self.readStream(task.request.httpBodyStream)
            if Debug.enabled {
                log.notice("api \(method, privacy: .public) \(target, privacy: .public) body=\(body?.count ?? -1)")
                if path == "/echo", let body, let text = String(data: body, encoding: .utf8), text.contains("report") {
                    log.notice("dashboard report: \(text, privacy: .public)")
                }
            }
            nonisolated(unsafe) let task = task
            Task {
                do {
                    let data = try await client.request(method, target, body: body)
                    finish(task, url, 200, data, "application/json")
                } catch {
                    finish(task, url, 502, Data("\(error)".utf8), "text/plain")
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        active.remove(ObjectIdentifier(task))
    }

    private func finish(_ task: any WKURLSchemeTask, _ url: URL, _ status: Int, _ data: Data, _ mime: String) {
        nonisolated(unsafe) let task = task
        DispatchQueue.main.async {
            guard self.active.remove(ObjectIdentifier(task)) != nil else { return }
            Self.deliver(task, url, status, data, mime)
        }
    }

    private static func deliver(_ task: any WKURLSchemeTask, _ url: URL, _ status: Int, _ data: Data, _ mime: String) {
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1",
                                       headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)"])!
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private static func mime(_ url: URL) -> String {
        switch url.pathExtension {
        case "html": "text/html"
        case "js": "text/javascript"
        case "css": "text/css"
        default: "application/octet-stream"
        }
    }

    private static func readStream(_ stream: InputStream?) -> Data? {
        guard let stream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buf = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let n = stream.read(&buf, maxLength: buf.count)
            if n <= 0 { break }
            data.append(buf, count: n)
        }
        return data
    }
}

@MainActor
enum DashboardWindow {
    static var window: NSWindow?

    static func show() {
        if let window { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true); return }
        let webRoot = (Bundle.main.resourceURL ?? URL(fileURLWithPath: ".")).appendingPathComponent("web")
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(LedgerSchemeHandler(webRoot: webRoot), forURLScheme: "ledger")
        let web = WKWebView(frame: .zero, configuration: config)
        web.load(URLRequest(url: URL(string: "ledger://app/index.html\(Debug.enabled ? "?debug=1" : "")")!))
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 520, height: 360),
                         styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        w.title = "Claude Ledger"
        w.contentView = web
        w.isReleasedWhenClosed = false
        w.center()
        w.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        window = w
    }
}
