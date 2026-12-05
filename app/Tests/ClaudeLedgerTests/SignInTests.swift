import XCTest
@testable import ClaudeLedger

final class SignInTests: XCTestCase {
    func testPtyChildGetsControllingTerminal() throws {
        let child = try PTY.spawn(["sh", "-c", "ps -o tty= -p $$"], executable: "/bin/sh")
        var out = Data()
        var buf = [UInt8](repeating: 0, count: 256)
        while true {
            let n = read(child.master, &buf, buf.count)
            if n <= 0 { break }
            out.append(buf, count: n)
        }
        var status: Int32 = 0
        waitpid(child.pid, &status, 0)
        close(child.master)
        XCTAssertTrue(String(decoding: out, as: UTF8.self).contains("ttys"), String(decoding: out, as: UTF8.self))
    }
}

@MainActor
private func waitFor(_ done: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    for _ in 0..<80 where !done() { try await Task.sleep(nanoseconds: 100_000_000) }
    if !done() { XCTFail("timed out after 8s", file: file, line: line) }
}

private func grandchildPID(_ output: String) -> pid_t? {
    guard let range = output.range(of: "PID:") else { return nil }
    return pid_t(output[range.upperBound...].prefix { $0.isNumber })
}

extension SignInTests {
    @MainActor
    func testPasteHintThenBrowserSuccessCompletesWithOneProcess() async throws {
        let spawns = FileManager.default.temporaryDirectory.appendingPathComponent("signin-spawns-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: spawns) }
        let signIn = SignIn()
        var results: [Bool] = []
        signIn.onComplete = { results.append($0) }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo x >> '\(spawns.path)'; printf 'Paste code here if prompted > '; sleep 0.5; echo ok"]))
        XCTAssertTrue(signIn.inProgress)
        try await waitFor { !results.isEmpty }
        try await Task.sleep(nanoseconds: 500_000_000)
        XCTAssertEqual(results, [true])
        XCTAssertFalse(signIn.inProgress)
        XCTAssertEqual(try String(contentsOf: spawns, encoding: .utf8), "x\n")
    }

    @MainActor
    func testPastedCodeReachesTheLoginProcess() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo READY; read x; echo got:$x"]))
        try await waitFor { signIn.output.contains("READY") }
        XCTAssertTrue(signIn.submit(code: "hello42"))
        try await waitFor { result != nil }
        XCTAssertEqual(result, true)
        XCTAssertTrue(signIn.output.contains("got:hello42"), signIn.output)
    }

    @MainActor
    func testFailedLoginReportsFalseAndKeepsOutput() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo boom; exit 3"]))
        try await waitFor { result != nil }
        XCTAssertEqual(result, false)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertTrue(signIn.failed)
        XCTAssertTrue(signIn.output.contains("boom"), signIn.output)
    }

    @MainActor
    func testCancelStopsTheLoginProcess() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "sleep 30"]))
        signIn.cancel()
        try await waitFor { result != nil }
        XCTAssertEqual(result, false)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertFalse(signIn.failed)
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo again"]))
        try await waitFor { signIn.output.contains("again") && !signIn.inProgress }
        XCTAssertFalse(signIn.failed)
    }

    @MainActor
    func testCancelWithNothingRunningDoesNothing() {
        let signIn = SignIn()
        var results: [Bool] = []
        signIn.onComplete = { results.append($0) }
        signIn.cancel()
        XCTAssertTrue(results.isEmpty)
        XCTAssertFalse(signIn.submit(code: "abc"))
    }

    @MainActor
    func testSpawnFailureReportsFailedOnce() {
        let signIn = SignIn()
        var results: [Bool] = []
        signIn.onComplete = { results.append($0) }
        signIn.start(command: ("/nonexistent/claude", ["claude"]))
        XCTAssertEqual(results, [false])
        XCTAssertTrue(signIn.failed)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertFalse(signIn.output.isEmpty)
    }

    @MainActor
    func testOutputArrivesInOrderBeforeCompletion() async throws {
        let signIn = SignIn()
        var outputAtCompletion = ""
        signIn.onComplete = { _ in outputAtCompletion = signIn.output }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "i=1; while [ $i -le 300 ]; do echo line$i; i=$((i+1)); done"]))
        try await waitFor { !outputAtCompletion.isEmpty }
        let lines = outputAtCompletion.split(whereSeparator: \.isNewline).filter { $0.hasPrefix("line") }
        XCTAssertEqual(lines.map(String.init), (1...300).map { "line\($0)" })
    }

    @MainActor
    func testLoginWhoseHelperKeepsTheTerminalOpenStillCompletes() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "sleep 3 & echo done"]))
        try await waitFor { result != nil }
        XCTAssertEqual(result, true)
    }

    @MainActor
    func testSecondStartWhileRunningIsIgnored() async throws {
        let signIn = SignIn()
        var results: [Bool] = []
        signIn.onComplete = { results.append($0) }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo first; sleep 1"]))
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo second"]))
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertTrue(signIn.inProgress)
        try await waitFor { !results.isEmpty }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(results, [true])
        XCTAssertFalse(signIn.output.contains("second"), signIn.output)
    }

    @MainActor
    func testCancelEndsAWrappedChildAndItsGrandchild() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "sleep 30 & echo PID:$!; wait; true"]))
        try await waitFor { signIn.output.unicodeScalars.contains("\n") && grandchildPID(signIn.output) != nil }
        let pid = try XCTUnwrap(grandchildPID(signIn.output))
        signIn.cancel()
        try await waitFor { result != nil }
        XCTAssertEqual(result, false)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertNotEqual(kill(pid, 0), 0, "grandchild \(pid) still running")
    }

    @MainActor
    func testCancelForceKillsALoginThatIgnoresTerm() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "trap '' TERM; echo READY; while :; do sleep 1; done"]))
        try await waitFor { signIn.output.contains("READY") }
        signIn.cancel()
        try await waitFor { result != nil }
        XCTAssertEqual(result, false)
        XCTAssertFalse(signIn.inProgress)
    }

    @MainActor
    func testPastedCodeIsNotEchoedBack() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo READY; read x; echo len:${#x}"]))
        try await waitFor { signIn.output.contains("READY") }
        XCTAssertTrue(signIn.submit(code: "secret-code-123"))
        try await waitFor { result != nil }
        XCTAssertTrue(signIn.output.contains("len:15"), signIn.output)
        XCTAssertFalse(signIn.output.contains("secret-code-123"), signIn.output)
    }

    @MainActor
    func testCodeWithControlCharactersIsRejected() async throws {
        let signIn = SignIn()
        signIn.start(command: ("/bin/sh", ["sh", "-c", "sleep 5"]))
        XCTAssertFalse(signIn.submit(code: "abc\u{3}def"))
        XCTAssertFalse(signIn.submit(code: "abc\ndef"))
        XCTAssertFalse(signIn.submit(code: String(repeating: "a", count: 600)))
        signIn.cancel()
    }

    @MainActor
    func testRegisterRefusedWhenTranslocated() {
        let model = Model()
        XCTAssertFalse(model.register(bundlePath: "/private/var/folders/x/AppTranslocation/U/d/Claude Ledger.app"))
        XCTAssertTrue(model.registerLines.isEmpty)
    }
}
