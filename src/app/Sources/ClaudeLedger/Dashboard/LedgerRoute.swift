import Foundation

/// Where a `ledger://app/...` request goes: the service socket, a file in the bundled web root, or nowhere.
enum LedgerRoute: Equatable {
    case socket(String)
    case file(URL)
    case notFound

    /// Maps a URL to its destination. Anything off host `app`, with a dot segment (also percent-encoded), a control character, or resolving outside `webRoot` (symlinks followed on both sides) is `.notFound`. The `.socket` path is the percent-encoded string that was validated, sent as is.
    static func resolve(_ url: URL, webRoot: URL) -> LedgerRoute {
        guard url.scheme == "ledger", url.host == "app" else { return .notFound }
        let rawPath = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
        let encoded = rawPath.isEmpty ? "/" : rawPath
        guard isClean(encoded) else { return .notFound }
        if encoded == "/api" || encoded.hasPrefix("/api/") {
            let rest = String(encoded.dropFirst(4))
            return .socket(rest.isEmpty ? "/" : rest)
        }
        let relative = encoded == "/" ? "index.html" : (url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path)
        guard !relative.split(separator: "/").contains("..") else { return .notFound }
        let file = webRoot.appendingPathComponent(relative).standardizedFileURL
        let realBase = webRoot.resolvingSymlinksInPath().standardizedFileURL.path
        return file.resolvingSymlinksInPath().path.hasPrefix(realBase + "/") ? .file(file) : .notFound
    }

    /// Whether a percent-encoded query is safe to forward: no raw space or control character, and none once decoded. An encoded space (`%20`) is fine.
    static func isCleanQuery(_ encodedQuery: String) -> Bool {
        guard let decoded = encodedQuery.removingPercentEncoding else { return false }
        let raw = encodedQuery.unicodeScalars.allSatisfy { $0.value > 0x20 && $0.value != 0x7F }
        return raw && decoded.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value != 0x7F }
    }

    private static func isClean(_ encodedPath: String) -> Bool {
        let decoded = encodedPath.removingPercentEncoding ?? ""
        guard !decoded.isEmpty, decoded.unicodeScalars.allSatisfy({ $0.value > 0x20 && $0.value != 0x7F }) else { return false }
        return encodedPath.split(separator: "/").allSatisfy { segment in
            let name = String(segment).removingPercentEncoding ?? ".."
            return name != ".." && name != "."
        }
    }
}
