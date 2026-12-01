import Foundation

enum LedgerRoute: Equatable {
    case socket(String)
    case file(URL)
    case notFound

    static func resolve(_ url: URL, webRoot: URL) -> LedgerRoute {
        guard url.scheme == "ledger", url.host == "app" else { return .notFound }
        let path = url.path.isEmpty ? "/" : url.path
        if path == "/api" || path.hasPrefix("/api/") {
            let rest = String(path.dropFirst(4))
            return .socket(rest.isEmpty ? "/" : rest)
        }
        let relative = path == "/" ? "index.html" : String(path.dropFirst())
        guard !relative.split(separator: "/").contains("..") else { return .notFound }
        return .file(webRoot.appendingPathComponent(relative))
    }
}
