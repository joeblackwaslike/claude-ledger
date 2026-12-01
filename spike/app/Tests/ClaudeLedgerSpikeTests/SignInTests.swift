import XCTest
@testable import ClaudeLedgerSpike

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
