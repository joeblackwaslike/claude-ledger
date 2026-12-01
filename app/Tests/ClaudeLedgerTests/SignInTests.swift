import XCTest
@testable import ClaudeLedger

final class SignInTests: XCTestCase {
    func testDetectsPasteCodePrompt() {
        XCTAssertTrue(SignIn.needsPastedCode("Paste code here if prompted > "))
        XCTAssertTrue(SignIn.needsPastedCode("Enter the authorization code:"))
    }

    func testPasteUrlHintIsNotACodePrompt() {
        XCTAssertFalse(SignIn.needsPastedCode("If the browser did not open, paste this URL into your browser: https://claude.ai/oauth"))
    }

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

    func testBrowserFlowNeedsNoCode() {
        XCTAssertFalse(SignIn.needsPastedCode("Opening browser to sign in...\nLogin successful"))
        XCTAssertFalse(SignIn.needsPastedCode(""))
    }

    @MainActor
    func testFinalLineSurvivesImmediateExit() async throws {
        let signIn = SignIn()
        signIn.start(executable: "/bin/sh", arguments: ["-c", "echo done"])
        for _ in 0..<30 where !signIn.output.contains("done\n") {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertTrue(signIn.output.contains("done\n"), signIn.output)
    }
}

extension SignInTests {
    @MainActor
    func testChunksArriveInOrderAndCompletionReportsSuccess() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(executable: "/bin/sh", arguments: ["-c", "i=1; while [ $i -le 300 ]; do echo line$i; i=$((i+1)); done"])
        for _ in 0..<50 where !(signIn.output.contains("line300\n") && result != nil) {
            try await Task.sleep(nanoseconds: 100_000_000)
        }
        XCTAssertEqual(result, true)
        let lines = signIn.output.split(separator: "\n").filter { $0.hasPrefix("line") }
        XCTAssertEqual(lines.count, 300)
        XCTAssertEqual(lines.map(String.init), (1...300).map { "line\($0)" })
    }

    @MainActor
    func testFailureReportsFalse() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(executable: "/bin/sh", arguments: ["-c", "exit 3"])
        for _ in 0..<30 where result == nil { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(result, false)
    }
}

extension SignInTests {
    @MainActor
    func testPromptThenNonZeroExitStillFallsBackToPTY() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(
            executable: "/bin/sh",
            arguments: ["-c", "echo 'Paste code here'; exit 1"],
            pty: ("/bin/sh", ["sh", "-c", "echo PTYRAN"])
        )
        for _ in 0..<50 where result == nil { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertTrue(signIn.output.contains("[rerun under PTY"), signIn.output)
        XCTAssertTrue(signIn.output.contains("PTYRAN"), signIn.output)
        XCTAssertEqual(result, true)
    }

    @MainActor
    func testPastedCodeReachesPTYChild() async throws {
        let model = Model(codeProvider: { "hello42" })
        var result: Bool?
        let done = model.signIn.onComplete
        model.signIn.onComplete = { result = $0; done?($0) }
        model.signIn.start(
            executable: "/bin/sh",
            arguments: ["-c", "echo 'Paste code here'; sleep 5"],
            pty: ("/bin/sh", ["sh", "-c", "read x; echo got:$x"])
        )
        for _ in 0..<50 where result == nil { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertTrue(model.signIn.output.contains("got:hello42"), model.signIn.output)
    }

    @MainActor
    func testRegisterRefusedWhenTranslocated() {
        let model = Model(codeProvider: { nil })
        XCTAssertFalse(model.register(bundlePath: "/private/var/folders/x/AppTranslocation/U/d/Claude Ledger.app"))
        XCTAssertTrue(model.registerLines.isEmpty)
    }
}
