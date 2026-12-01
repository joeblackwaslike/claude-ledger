import Foundation
import Darwin

@MainActor
final class SignIn: ObservableObject {
    @Published var output = ""
    @Published var needsCode = false
    private var running = false
    private var generation = 0
    private var plain: Process?
    private var masterFD: Int32 = -1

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
        let p = Process()
        p.executableURL = URL(fileURLWithPath: executable)
        p.arguments = arguments
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = pipe
        p.standardInput = FileHandle.nullDevice
        var collected = ""
        pipe.fileHandleForReading.readabilityHandler = { [weak self] h in
            let data = h.availableData
            if data.isEmpty { h.readabilityHandler = nil; return }
            let s = String(decoding: data, as: UTF8.self)
            Task { @MainActor in
                guard let self, self.generation == mine else { return }
                collected += s
                self.output += s
                if self.plain === p, Self.needsPastedCode(collected) { self.rerunUnderPTY() }
            }
        }
        p.terminationHandler = { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == mine, self.plain === p else { return }
                self.plain = nil
                self.running = false
            }
        }
        plain = p
        do { try p.run() } catch {
            output += "spawn failed: \(error)\n"
            plain = nil
            running = false
        }
    }

    private func rerunUnderPTY() {
        guard masterFD < 0, let first = plain else { return }
        plain = nil
        (first.standardOutput as? Pipe)?.fileHandleForReading.readabilityHandler = nil
        first.terminate()
        first.waitUntilExit()
        do {
            let child = try PTY.spawn(["zsh", "-lc", "claude auth login"])
            masterFD = child.master
            needsCode = true
            output += "\n[rerun under PTY, pid \(child.pid)]\n"
            watch(child)
        } catch {
            output += "\(error)\n"
            running = false
        }
    }

    private func watch(_ child: PTY.Spawned) {
        let source = DispatchSource.makeReadSource(fileDescriptor: child.master, queue: .global())
        source.setEventHandler { [weak self] in
            var buf = [UInt8](repeating: 0, count: 4096)
            let n = read(child.master, &buf, buf.count)
            if n > 0 {
                let s = String(decoding: buf[0..<n], as: UTF8.self)
                Task { @MainActor in self?.output += s }
                return
            }
            if n < 0, errno == EINTR || errno == EAGAIN { return }
            source.cancel()
        }
        source.setCancelHandler { [weak self] in
            var status: Int32 = 0
            waitpid(child.pid, &status, 0)
            Task { @MainActor in
                if let self, self.masterFD == child.master { self.masterFD = -1 }
                close(child.master)
                guard let self else { return }
                self.needsCode = false
                self.running = false
                self.output += "\n[login process exited]\n"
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
