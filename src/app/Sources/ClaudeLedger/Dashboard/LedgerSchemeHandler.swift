import Foundation
import os
import WebKit

/// Serves `ledger://app/*`: bundled web files from `webRoot`, and `GET /api/*` forwarded to the service socket with its status and content type unchanged.
@MainActor
final class LedgerSchemeHandler: NSObject, WKURLSchemeHandler {
    let webRoot: URL
    let client: ServiceClient
    private static let log = Logger(subsystem: "com.claudeledger.app", category: "dashboard")
    private var active = Set<ObjectIdentifier>()
    private var inflight: [ObjectIdentifier: Task<Void, Never>] = [:]

    /// How many service round trips are still running.
    var inflightCount: Int { inflight.count }

    init(webRoot: URL, client: ServiceClient = ServiceClient()) {
        self.webRoot = webRoot
        self.client = client
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        active.insert(ObjectIdentifier(task))
        guard task.request.httpMethod == nil || task.request.httpMethod == "GET" else {
            finish(task, url, 405, Data("method not allowed".utf8), "text/plain")
            return
        }
        switch LedgerRoute.resolve(url, webRoot: webRoot) {
        case .notFound:
            finish(task, url, 404, Data("not found".utf8), "text/plain")
        case .file(let file):
            if let data = try? Data(contentsOf: file) {
                finish(task, url, 200, data, Self.mime(file))
            } else {
                finish(task, url, 404, Data("missing".utf8), "text/plain")
            }
        case .socket(let path):
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery
            if let query, !LedgerRoute.isCleanQuery(query) {
                finish(task, url, 400, Data("bad query".utf8), "text/plain")
                return
            }
            let target = query.map { "\(path)?\($0)" } ?? path
            let id = ObjectIdentifier(task)
            inflight[id] = Task { [weak self, client] in
                do {
                    let reply = try await client.send("GET", target, body: nil)
                    guard let self, !Task.isCancelled else { return }
                    inflight[id] = nil
                    finish(task, url, reply.status, reply.body, reply.contentType)
                } catch {
                    guard let self, !Task.isCancelled else { return }
                    inflight[id] = nil
                    fail(task, url, error)
                }
            }
        }
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        active.remove(id)
        inflight.removeValue(forKey: id)?.cancel()
    }

    private func fail(_ task: any WKURLSchemeTask, _ url: URL, _ error: Error) {
        let invalid = (error as? ServiceError)?.kind == .invalidResponse
        Self.log.error("service call failed: \(String(describing: type(of: error)), privacy: .public) \(invalid ? "invalid response" : "connection", privacy: .public) route \(url.path, privacy: .public)")
        let message = invalid ? "invalid service response" : "service unreachable"
        finish(task, url, 502, Data(#"{"error":"\#(message)"}"#.utf8), "application/json")
    }

    private func finish(_ task: any WKURLSchemeTask, _ url: URL, _ status: Int, _ data: Data, _ mime: String) {
        guard active.remove(ObjectIdentifier(task)) != nil else { return }
        guard let response = HTTPURLResponse(
            url: url, statusCode: status, httpVersion: "HTTP/1.1",
            headerFields: ["Content-Type": mime, "Content-Length": "\(data.count)"]
        ) ?? HTTPURLResponse(url: url, statusCode: 500, httpVersion: "HTTP/1.1", headerFields: nil) else {
            task.didFailWithError(URLError(.badServerResponse))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    private static func mime(_ url: URL) -> String {
        switch url.pathExtension {
        case "html": "text/html"
        case "js": "text/javascript"
        case "css": "text/css"
        case "svg": "image/svg+xml"
        case "json": "application/json"
        default: "application/octet-stream"
        }
    }
}
