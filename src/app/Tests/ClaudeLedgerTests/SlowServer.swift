import Foundation

/// A one-path HTTP server on a Unix socket that waits `delay` seconds before each reply.
final class SlowServer {
    let path = "/tmp/cl-slow-\(UUID().uuidString.prefix(8)).sock"
    private let fd: Int32
    private let lock = NSLock()
    private var served = 0
    private var heads: [String] = []
    private var dropped = 0

    /// How many requests have been accepted so far.
    var requests: Int {
        lock.lock()
        defer { lock.unlock() }
        return served
    }

    /// How many clients hung up while the server was still waiting to reply.
    var disconnects: Int {
        lock.lock()
        defer { lock.unlock() }
        return dropped
    }

    /// The raw text of every request received, in order.
    var received: [String] {
        lock.lock()
        defer { lock.unlock() }
        return heads
    }

    /// With `failPosts`, every POST is answered with a 500; `status` and `contentType` set the status and type of every other reply.
    init(delay: TimeInterval, body: String, failPosts: Bool = false, status: Int = 200, contentType: String = "application/json", route: ((String) -> String)? = nil) throws {
        unlink(path)
        fd = socket(AF_UNIX, SOCK_STREAM, 0)
        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        withUnsafeMutableBytes(of: &addr.sun_path) { buf in
            _ = path.withCString { strncpy(buf.baseAddress!.assumingMemoryBound(to: CChar.self), $0, buf.count - 1) }
        }
        let bound = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
        }
        guard bound == 0, listen(fd, 8) == 0 else { throw NSError(domain: "SlowServer", code: Int(errno)) }
        func build(_ body: String) -> String {
            "HTTP/1.1 \(status) Status\r\nContent-Type: \(contentType)\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
        }
        let reply = build(body)
        let failure = "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        let listener = fd
        Thread.detachNewThread { [self] in
            while true {
                let client = accept(listener, nil, nil)
                guard client >= 0 else { return }
                var buf = [UInt8](repeating: 0, count: 4096)
                let count = read(client, &buf, buf.count)
                lock.lock()
                served += 1
                heads.append(String(decoding: buf.prefix(max(0, count)), as: UTF8.self))
                lock.unlock()
                var watch = pollfd(fd: client, events: Int16(POLLIN), revents: 0)
                if poll(&watch, 1, Int32(delay * 1000)) > 0 {
                    var probe: UInt8 = 0
                    if read(client, &probe, 1) <= 0 {
                        lock.lock()
                        dropped += 1
                        lock.unlock()
                        close(client)
                        continue
                    }
                }
                let head = String(decoding: buf.prefix(max(0, count)), as: UTF8.self)
                let isPost = head.hasPrefix("POST")
                let routed = route.map { build($0(head)) } ?? reply
                _ = (failPosts && isPost ? failure : routed).withCString { write(client, $0, strlen($0)) }
                close(client)
            }
        }
    }

    deinit {
        close(fd)
        unlink(path)
    }
}
