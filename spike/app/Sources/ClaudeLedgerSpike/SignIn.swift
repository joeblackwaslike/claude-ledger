import Foundation
import Darwin

@MainActor
final class SignIn: ObservableObject {
    @Published var output = ""
    @Published var needsCode = false
    private var masterFD: Int32 = -1

    nonisolated static func needsPastedCode(_ text: String) -> Bool {
        let t = text.lowercased()
        return t.contains("paste") || t.contains("enter the code") || t.contains("authorization code") || t.contains("enter code")
    }

    func start() {
        output = "Running claude auth login...\n"
        needsCode = false
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/bin/zsh")
        p.arguments = ["-lc", "claude auth login"]
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        p.standardInput = FileHandle.nullDevice
        var collected = ""
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let s = String(decoding: h.availableData, as: UTF8.self)
            guard !s.isEmpty else { return }
            Task { @MainActor in
                collected += s
                self?.output += s
                if Self.needsPastedCode(collected) { self?.rerunUnderPTY() }
            }
        }
        do { try p.run() } catch { output += "spawn failed: \(error)\n" }
    }

    private func rerunUnderPTY() {
        guard masterFD < 0 else { return }
        var master: Int32 = -1
        var slave: Int32 = -1
        guard openpty(&master, &slave, nil, nil, nil) == 0 else { output += "openpty failed\n"; return }
        masterFD = master
        var actions: posix_spawn_file_actions_t? = nil
        posix_spawn_file_actions_init(&actions)
        for fd in 0...2 { posix_spawn_file_actions_adddup2(&actions, slave, Int32(fd)) }
        posix_spawn_file_actions_addclose(&actions, master)
        var attr: posix_spawnattr_t? = nil
        posix_spawnattr_init(&attr)
        posix_spawnattr_setflags(&attr, Int16(POSIX_SPAWN_SETSID))
        var pid: pid_t = 0
        let argv: [String] = ["zsh", "-lc", "claude auth login"]
        let args: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
        let rc = posix_spawn(&pid, "/bin/zsh", &actions, &attr, args, environ)
        args.forEach { free($0) }
        close(slave)
        guard rc == 0 else { output += "posix_spawn failed: \(rc)\n"; return }
        needsCode = true
        output += "\n[rerun under PTY, pid \(pid)]\n"
        let source = DispatchSource.makeReadSource(fileDescriptor: master, queue: .global())
        source.setEventHandler { [weak self] in
            var buf = [UInt8](repeating: 0, count: 4096)
            let n = read(master, &buf, buf.count)
            guard n > 0 else { source.cancel(); return }
            let s = String(decoding: buf[0..<n], as: UTF8.self)
            Task { @MainActor in self?.output += s }
        }
        source.resume()
    }

    func submit(code: String) {
        guard masterFD >= 0 else { return }
        let line = code + "\r"
        _ = line.withCString { write(masterFD, $0, strlen($0)) }
    }
}
