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
private func waitFor(_ signIn: SignIn, _ done: () -> Bool) async throws {
    for _ in 0..<50 where !done() { try await Task.sleep(nanoseconds: 100_000_000) }
}

extension SignInTests {
    @MainActor
    func testPasteHintThenBrowserSuccessCompletesWithOneProcess() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo SPAWNED; printf 'Paste code here if prompted > '; sleep 0.3; echo ok"]))
        XCTAssertTrue(signIn.inProgress)
        try await waitFor(signIn) { result != nil }
        XCTAssertEqual(result, true)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertEqual(signIn.output.components(separatedBy: "SPAWNED").count - 1, 1, signIn.output)
    }

    @MainActor
    func testPastedCodeReachesTheLoginProcess() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "read x; echo got:$x"]))
        signIn.submit(code: "hello42")
        try await waitFor(signIn) { result != nil }
        XCTAssertEqual(result, true)
        XCTAssertTrue(signIn.output.contains("got:hello42"), signIn.output)
    }

    @MainActor
    func testFailedLoginReportsFalseAndKeepsOutput() async throws {
        let signIn = SignIn()
        var result: Bool?
        signIn.onComplete = { result = $0 }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo boom; exit 3"]))
        try await waitFor(signIn) { result != nil }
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
        try await waitFor(signIn) { result != nil }
        XCTAssertEqual(result, false)
        XCTAssertFalse(signIn.inProgress)
        XCTAssertFalse(signIn.failed)
    }

    @MainActor
    func testSecondStartWhileRunningIsIgnored() async throws {
        let signIn = SignIn()
        var results: [Bool] = []
        signIn.onComplete = { results.append($0) }
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo first; sleep 0.3"]))
        signIn.start(command: ("/bin/sh", ["sh", "-c", "echo second"]))
        try await waitFor(signIn) { !results.isEmpty }
        try await Task.sleep(nanoseconds: 300_000_000)
        XCTAssertEqual(results, [true])
        XCTAssertFalse(signIn.output.contains("second"), signIn.output)
    }

    @MainActor
    func testRegisterRefusedWhenTranslocated() {
        let model = Model()
        XCTAssertFalse(model.register(bundlePath: "/private/var/folders/x/AppTranslocation/U/d/Claude Ledger.app"))
        XCTAssertTrue(model.registerLines.isEmpty)
    }
}
