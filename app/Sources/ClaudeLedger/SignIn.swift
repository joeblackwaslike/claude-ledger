import Foundation
import Darwin

/// Runs `claude auth login` once, in a pseudo-terminal.
///
/// The login opens the browser and normally finishes by itself when the browser hands the token back.
/// It always prints "Paste code here if prompted", so that line is not a signal; the terminal is there only
/// so a code the user chooses to paste can reach the process. The run ends when the process exits.
@MainActor
final class SignIn: ObservableObject {
    @Published private(set) var output = ""
    @Published private(set) var inProgress = false
    @Published private(set) var failed = false

    typealias Command = (executable: String, argv: [String])
    nonisolated static let loginCommand: Command = ("/bin/zsh", ["zsh", "-lc", "claude auth login"])

    var onComplete: ((Bool) -> Void)?
    private var child: PTY.Spawned?
    private var cancelled = false

    func start(command: Command = SignIn.loginCommand) {
        guard !inProgress else { return }
        output = ""
        failed = false
        cancelled = false
        do {
            let spawned = try PTY.spawn(command.argv, executable: command.executable)
            child = spawned
            inProgress = true
            watch(spawned)
        } catch {
            output = "\(error)\n"
            failed = true
            onComplete?(false)
        }
    }

    func submit(code: String) {
        guard let child, !code.isEmpty else { return }
        let line = code + "\r"
        _ = line.withCString { write(child.master, $0, strlen($0)) }
    }

    func cancel() {
        guard let child else { return }
        cancelled = true
        kill(child.pid, SIGTERM)
    }

    private enum Event {
        case text(String)
        case exit(Bool)
    }

    private func watch(_ spawned: PTY.Spawned) {
        let (events, continuation) = AsyncStream.makeStream(of: Event.self)
        Task { [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .text(let text): self.output += text
                case .exit(let ok): self.finish(ok: ok)
                }
            }
        }
        let source = DispatchSource.makeReadSource(fileDescriptor: spawned.master, queue: DispatchQueue(label: "claude-ledger.signin"))
        source.setEventHandler {
            var buf = [UInt8](repeating: 0, count: 4096)
            let n = read(spawned.master, &buf, buf.count)
            if n > 0 {
                continuation.yield(.text(String(decoding: buf[0..<n], as: UTF8.self)))
                return
            }
            if n < 0, errno == EINTR || errno == EAGAIN { return }
            source.cancel()
        }
        source.setCancelHandler {
            var status: Int32 = 0
            waitpid(spawned.pid, &status, 0)
            close(spawned.master)
            continuation.yield(.exit(status == 0))
            continuation.finish()
        }
        source.resume()
    }

    private func finish(ok: Bool) {
        child = nil
        inProgress = false
        failed = !ok && !cancelled
        logger.notice("signin completed ok=\(ok, privacy: .public) cancelled=\(self.cancelled, privacy: .public)")
        onComplete?(ok)
    }
}
