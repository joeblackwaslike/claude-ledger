import Foundation
import Darwin

@MainActor
final class SignIn: ObservableObject {
    @Published var output = ""
    @Published var needsCode = false
    enum Event {
        case chunk(String)
        case plainEOF
        case plainExit(Bool)
        case ptyExit(Bool)
    }

    typealias PTYCommand = (executable: String, argv: [String])
    nonisolated static let defaultPTYCommand: PTYCommand = ("/bin/zsh", ["zsh", "-lc", "claude auth login"])

    var onComplete: ((Bool) -> Void)?
    var onNeedsCode: (() -> Void)?
    private var running = false
    private var plainSawEOF = false
    private var plainExitOK: Bool?
    private var ptyCommand = SignIn.defaultPTYCommand
    private var generation = 0
    private var plain: Process?
    private var masterFD: Int32 = -1
    private var chunks: AsyncStream<Event>.Continuation?
    private var collected = ""

    nonisolated static func needsPastedCode(_ text: String) -> Bool {
        let t = text.lowercased()
        return ["paste code", "paste the code", "enter code", "enter the code", "authorization code"].contains { t.contains($0) }
    }

    func start(
        executable: String = "/bin/zsh",
        arguments: [String] = ["-lc", "claude auth login"],
        pty: PTYCommand = SignIn.defaultPTYCommand
    ) {
        guard !running else { return }
        running = true
        generation += 1
        let mine = generation
        output = "Running claude auth login...\n"
        needsCode = false
        collected = ""
        plainSawEOF = false
        plainExitOK = nil
        ptyCommand = pty

        let (stream, continuation) = AsyncStream.makeStream(of: Event.self)
        chunks = continuation
        Task { [weak self] in
            for await event in stream {
                guard let self, self.generation == mine else { return }
                self.handle(event)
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
                continuation.yield(.plainEOF)
                return
            }
            continuation.yield(.chunk(String(decoding: data, as: UTF8.self)))
        }
        p.terminationHandler = { proc in
            continuation.yield(.plainExit(proc.terminationStatus == 0))
        }
        plain = p
        do { try p.run() } catch {
            output += "spawn failed: \(error)\n"
            plain = nil
            running = false
            continuation.finish()
        }
    }

    private func handle(_ event: Event) {
        switch event {
        case .chunk(let chunk):
            collected += chunk
            output += chunk
            if plain != nil, Self.needsPastedCode(collected) { rerunUnderPTY() }
        case .plainEOF:
            plainSawEOF = true
            completePlainIfDone()
        case .plainExit(let ok):
            plainExitOK = ok
            completePlainIfDone()
        case .ptyExit(let ok):
            if masterFD >= 0 {
                close(masterFD)
                masterFD = -1
            }
            complete(ok: ok, path: "pty")
        }
    }

    private func completePlainIfDone() {
        guard plain != nil, plainSawEOF, let ok = plainExitOK else { return }
        complete(ok: ok, path: "plain")
    }

    private func complete(ok: Bool, path: String) {
        chunks?.finish()
        chunks = nil
        plain = nil
        running = false
        needsCode = false
        logger.notice("signin completed path=\(path, privacy: .public) ok=\(ok, privacy: .public)")
        onComplete?(ok)
    }

    private func rerunUnderPTY() {
        guard masterFD < 0, let first = plain else { return }
        plain = nil
        let mine = generation
        (first.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        first.terminate()
        let command = ptyCommand
        Task { [weak self] in
            await Task.detached { first.waitUntilExit() }.value
            self?.spawnPTY(command, generation: mine)
        }
    }

    private func spawnPTY(_ command: PTYCommand, generation mine: Int) {
        guard generation == mine else { return }
        do {
            let child = try PTY.spawn(command.argv, executable: command.executable)
            masterFD = child.master
            needsCode = true
            chunks?.yield(.chunk("\n[rerun under PTY, pid \(child.pid)]\n"))
            watch(child)
            onNeedsCode?()
        } catch {
            output += "\(error)\n"
            chunks?.finish()
            chunks = nil
            running = false
            onComplete?(false)
        }
    }

    private func watch(_ child: PTY.Spawned) {
        let continuation = chunks
        let source = DispatchSource.makeReadSource(fileDescriptor: child.master, queue: DispatchQueue(label: "claude-ledger.signin.pty"))
        source.setEventHandler {
            var buf = [UInt8](repeating: 0, count: 4096)
            let n = read(child.master, &buf, buf.count)
            if n > 0 {
                continuation?.yield(.chunk(String(decoding: buf[0..<n], as: UTF8.self)))
                return
            }
            if n < 0, errno == EINTR || errno == EAGAIN { return }
            source.cancel()
        }
        source.setCancelHandler {
            var status: Int32 = 0
            waitpid(child.pid, &status, 0)
            continuation?.yield(.chunk("\n[login process exited]\n"))
            continuation?.yield(.ptyExit(status == 0))
        }
        source.resume()
    }

    func submit(code: String) {
        guard masterFD >= 0 else { return }
        let line = code + "\r"
        _ = line.withCString { write(masterFD, $0, strlen($0)) }
    }
}
