import AppKit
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
    nonisolated static let maxCodeLength = 512
    private static let outputLimit = 4000
    private static let killGrace: TimeInterval = 2

    var onComplete: ((Bool) -> Void)?
    private var terminal: LoginTerminal?
    private var cancelled = false
    private var quitObserver: NSObjectProtocol?

    init() {
        quitObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.terminal?.signalGroup(SIGTERM) }
        }
    }

    func start(command: Command = SignIn.loginCommand) {
        guard !inProgress else { return }
        output = ""
        failed = false
        cancelled = false
        do {
            let spawned = try PTY.spawn(command.argv, executable: command.executable)
            let terminal = LoginTerminal(spawned)
            self.terminal = terminal
            inProgress = true
            watch(terminal)
        } catch {
            output = "\(error)\n"
            failed = true
            onComplete?(false)
        }
    }

    /// Sends a pasted code to the login. Refuses control characters and overlong input.
    @discardableResult
    func submit(code: String) -> Bool {
        guard let terminal, Self.isPlausibleCode(code) else { return false }
        return terminal.write(code + "\r")
    }

    nonisolated static func isPlausibleCode(_ code: String) -> Bool {
        !code.isEmpty && code.count <= maxCodeLength
            && code.unicodeScalars.allSatisfy { $0.value >= 0x20 && $0.value != 0x7f }
    }

    /// Ends the login: TERM to its process group, KILL if it is still running after a short grace period.
    func cancel() {
        guard let terminal else { return }
        cancelled = true
        terminal.signalGroup(SIGTERM)
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.killGrace) { [weak terminal] in
            terminal?.signalGroup(SIGKILL)
        }
    }

    private enum Event {
        case text(String)
        case exit(Bool)
    }

    private func watch(_ terminal: LoginTerminal) {
        let (events, continuation) = AsyncStream.makeStream(of: Event.self)
        Task { [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .text(let text): self.output = String((self.output + text).suffix(Self.outputLimit))
                case .exit(let ok): self.finish(ok: ok)
                }
            }
        }
        let queue = DispatchQueue(label: "claude-ledger.signin")
        let reader = DispatchSource.makeReadSource(fileDescriptor: terminal.master, queue: queue)
        let exit = DispatchSource.makeProcessSource(identifier: terminal.pid, eventMask: .exit, queue: queue)
        let drain = {
            while let text = terminal.read() { continuation.yield(.text(text)) }
        }
        reader.setEventHandler {
            drain()
            if terminal.atEOF { reader.cancel() }
        }
        reader.setCancelHandler { terminal.close() }
        exit.setEventHandler {
            drain()
            reader.cancel()
            exit.cancel()
            continuation.yield(.exit(terminal.reap()))
            continuation.finish()
        }
        reader.resume()
        exit.resume()
    }

    private func finish(ok: Bool) {
        terminal = nil
        inProgress = false
        failed = !ok && !cancelled
        logger.notice("signin completed ok=\(ok, privacy: .public) cancelled=\(self.cancelled, privacy: .public)")
        onComplete?(ok)
    }
}

/// The login child and its terminal. A lock keeps writes, signals and close from racing the reap,
/// so a late code write or signal never reaches a reused descriptor or process id.
final class LoginTerminal: @unchecked Sendable {
    let pid: pid_t
    let master: Int32
    private let lock = NSLock()
    private var reaped = false
    private var closed = false
    private(set) var atEOF = false

    init(_ spawned: PTY.Spawned) {
        pid = spawned.pid
        master = spawned.master
        _ = fcntl(master, F_SETFL, fcntl(master, F_GETFL) | O_NONBLOCK)
    }

    /// One chunk of output, or nil when nothing is ready or the terminal has closed.
    func read() -> String? {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return nil }
        var buf = [UInt8](repeating: 0, count: 4096)
        let n = Darwin.read(master, &buf, buf.count)
        if n > 0 { return String(decoding: buf[0..<n], as: UTF8.self) }
        if n == 0 || (errno != EAGAIN && errno != EINTR) { atEOF = true }
        return nil
    }

    func write(_ text: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard !closed, !reaped else { return false }
        let bytes = Array(text.utf8)
        return bytes.withUnsafeBufferPointer { Darwin.write(master, $0.baseAddress, $0.count) } == bytes.count
    }

    func signalGroup(_ signal: Int32) {
        lock.lock()
        defer { lock.unlock() }
        guard !reaped else { return }
        killpg(pid, signal)
    }

    /// Collects the exited child. True only for a clean exit.
    func reap() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        var status: Int32 = 0
        var rc: pid_t
        repeat { rc = waitpid(pid, &status, 0) } while rc < 0 && errno == EINTR
        reaped = true
        return rc == pid && status == 0
    }

    func close() {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        closed = true
        Darwin.close(master)
    }
}
