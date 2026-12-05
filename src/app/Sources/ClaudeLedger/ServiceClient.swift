import Foundation

struct ServiceError: Error, CustomStringConvertible {
    let description: String
}

struct ServiceClient {
    /// A loaded Mac (load average above 100) has delayed /status replies past 8 seconds.
    static let replyTimeoutSeconds = 20

    let socketPath: String

    init(socketPath: String = ServiceClient.defaultSocketPath) {
        self.socketPath = socketPath
    }

    static var defaultSocketPath: String {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/Claude Ledger/ledger.sock").path
    }

    func get(_ path: String) async throws -> Data {
        try await request("GET", path, body: nil)
    }

    func post(_ path: String, json: Data) async throws -> Data {
        try await request("POST", path, body: json)
    }

    func request(_ method: String, _ path: String, body: Data?) async throws -> Data {
        let reply = try await send(method, path, body: body)
        guard (200..<300).contains(reply.status) else {
            throw ServiceError(description: "HTTP \(reply.status): \(String(decoding: reply.body, as: UTF8.self))")
        }
        return reply.body
    }

    /// One round trip to the service that reports the reply's status, content type and body as they came, without throwing on a non-2xx status.
    func send(_ method: String, _ path: String, body: Data?) async throws -> (status: Int, contentType: String, body: Data) {
        let socketPath = socketPath
        return try await Task.detached {
            try Self.roundTrip(socketPath: socketPath, method: method, path: path, body: body)
        }.value
    }

    private static func roundTrip(
        socketPath: String, method: String, path: String, body: Data?
    ) throws -> (status: Int, contentType: String, body: Data) {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw ServiceError(description: "socket() failed: \(errno)") }
        defer { close(fd) }
        var one: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: ServiceClient.replyTimeoutSeconds, tv_usec: 0)
        setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let capacity = MemoryLayout.size(ofValue: addr.sun_path)
        guard socketPath.utf8.count < capacity else { throw ServiceError(description: "socket path too long") }
        withUnsafeMutableBytes(of: &addr.sun_path) { buf in
            _ = socketPath.withCString { strncpy(buf.baseAddress!.assumingMemoryBound(to: CChar.self), $0, capacity - 1) }
        }
        let connected = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard connected == 0 else { throw ServiceError(description: "connect \(socketPath) failed: errno \(errno)") }

        let body = body ?? (method == "GET" || method == "HEAD" ? nil : Data())
        var head = "\(method) \(path) HTTP/1.1\r\nHost: ledger\r\nConnection: close\r\n"
        if let body { head += "Content-Type: application/json\r\nContent-Length: \(body.count)\r\n" }
        var out = Data((head + "\r\n").utf8)
        if let body { out.append(body) }
        try out.withUnsafeBytes { raw in
            var sent = 0
            while sent < raw.count {
                let n = write(fd, raw.baseAddress! + sent, raw.count - sent)
                guard n > 0 else { throw ServiceError(description: "write failed: errno \(errno)") }
                sent += n
            }
        }

        var response = Data()
        var buf = [UInt8](repeating: 0, count: 16384)
        while true {
            let n = read(fd, &buf, buf.count)
            if n < 0 { throw ServiceError(description: "read failed: errno \(errno)") }
            if n == 0 { break }
            response.append(buf, count: n)
        }
        return try parseReply(response)
    }

    static func parseReply(_ response: Data) throws -> (status: Int, contentType: String, body: Data) {
        let sep = Data("\r\n\r\n".utf8)
        guard let range = response.range(of: sep) else { throw ServiceError(description: "malformed response") }
        let head = String(decoding: response[..<range.lowerBound], as: UTF8.self)
        let body = response[range.upperBound...]
        let lines = head.components(separatedBy: "\r\n")
        let status = lines[0].split(separator: " ").dropFirst().first.flatMap { Int($0) } ?? 0
        guard status > 0 else { throw ServiceError(description: "malformed status line") }
        let contentType = lines.dropFirst()
            .first { $0.lowercased().hasPrefix("content-type:") }
            .map { String($0.dropFirst("content-type:".count)).trimmingCharacters(in: .whitespaces) }
            ?? "application/octet-stream"
        let payload = head.lowercased().contains("transfer-encoding: chunked") ? try dechunk(Data(body)) : Data(body)
        return (status, contentType, payload)
    }

    private static func dechunk(_ data: Data) throws -> Data {
        var out = Data()
        var rest = data[...]
        let crlf = Data("\r\n".utf8)
        while let line = rest.range(of: crlf) {
            let sizeText = String(decoding: rest[..<line.lowerBound], as: UTF8.self)
            guard let size = Int(sizeText.split(separator: ";")[0], radix: 16) else { throw ServiceError(description: "bad chunk") }
            if size == 0 { break }
            let start = line.upperBound
            guard rest.distance(from: start, to: rest.endIndex) >= size + 2 else { throw ServiceError(description: "short chunk") }
            out.append(rest[start..<rest.index(start, offsetBy: size)])
            rest = rest[rest.index(start, offsetBy: size + 2)...]
        }
        return out
    }
}
