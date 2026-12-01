import Foundation
import Darwin

@MainActor
final class SignIn: ObservableObject {
    @Published var output = ""
    @Published var needsCode = false
    var onComplete: ((Bool) -> Void)?
    private var running = false
    private var generation = 0
    private var plain: Process?
    private var masterFD: Int32 = -1
    private var chunks: AsyncStream<String>.Continuation?
    private var collected = ""

    nonisolated static func needsPastedCode(_ text: String) -> Bool {
        let t = text.lowercased()
        return ["paste code", "paste the code", "enter code", "enter the code", "authorization code"].contains { t.contains($0) }
    }

    func start(executable: String = "/bin/zsh", arguments: [String] = ["-lc", "claude auth login"]) {
        guard !running else { return }
        running = true
        generation += 1
        let mine = generation
        output = "Running claude auth login...\n"
        needsCode = false
        collected = ""

        let (stream, continuation) = AsyncStream.makeStream(of: String.self)
        chunks = continuation
        Task { [weak self] in
            for await chunk in stream {
                guard let self, self.generation == mine else { return }
                self.consume(chunk)
            }
        }

        let p = Process()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        p.standardInput = FileHandle.nullDevice
        pipe.fileHandleForReading.readabilityHandler = { h in
            let data = h.availableData
            if data.isEmpty {
                h.readabilityHandler = nil
                continuation.finish()
                return
            }
            continuation.yield(String(decoding: data, as: UTF8.self))
        }
        p.terminationHandler = { [weak self] proc in
            let ok = proc.terminationStatus == 0
            Task { @MainActor in
                guard let self, self.generation == mine, self.plain === p else { return }
                self.complete(ok: ok, path: "plain")
            }
        }
        plain = p
        do { try p.run() } catch {
            output += "spawn failed: \(error)\n"
            plain = nil
            running = false
            continuation.finish()
        }
    }

    private func consume(_ chunk: String) {
        collected += chunk
        output += chunk
        if plain != nil, Self.needsPastedCode(collected) { rerunUnderPTY() }
    }

    private func complete(ok: Bool, path: String) {
        plain = nil
        running = false
        needsCode = false
        log.notice("signin completed path=\(path, privacy: .public) ok=\(ok, privacy: .public)")
        onComplete?(ok)
    }

    private func rerunUnderPTY() {
        guard masterFD < 0, let first = plain else { return }
        plain = nil
        let mine = generation
        (first.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        first.terminate()
        Task { [weak self] in
            await Task.detached { first.waitUntilExit() }.value
            self?.spawnPTY(generation: mine)
        }
    }

    private func spawnPTY(generation mine: Int) {
        guard generation == mine else { return }
        do {
            let child = try PTY.spawn(["zsh", "-lc", "claude auth login"])
            masterFD = child.master
            needsCode = true
            chunks?.yield("\n[rerun under PTY, pid \(child.pid)]\n")
            watch(child, generation: mine)
        } catch {
            output += "\(error)\n"
            running = false
            chunks?.finish()
            onComplete?(false)
        }
    }

    private func watch(_ child: PTY.Spawned, generation mine: Int) {
        let continuation = chunks
        let source = DispatchSource.makeReadSource(fileDescriptor: child.master, queue: DispatchQueue(label: "claude-ledger.signin.pty"))
        source.setEventHandler {
            var buf = [UInt8](repeating: 0, count: 4096)
            let n = read(child.master, &buf, buf.count)
            if n > 0 {
                continuation?.yield(String(decoding: buf[0..<n], as: UTF8.self))
                return
            }
            if n < 0, errno == EINTR || errno == EAGAIN { return }
            source.cancel()
        }
        source.setCancelHandler { [weak self] in
            var status: Int32 = 0
            waitpid(child.pid, &status, 0)
            let ok = status == 0
            continuation?.yield("\n[login process exited]\n")
            continuation?.finish()
            Task { @MainActor in
                if let self, self.masterFD == child.master { self.masterFD = -1 }
                close(child.master)
                guard let self, self.generation == mine else { return }
                self.complete(ok: ok, path: "pty")
            }
        }
        source.resume()
    }

    func submit(code: String) {
        guard masterFD >= 0 else { return }
        let line = code + "\r"
        _ = line.withCString { write(masterFD, $0, strlen($0)) }
    }
}
