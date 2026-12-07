import XCTest
@testable import ClaudeLedger

final class JSONSpliceTests: XCTestCase {
    private let fixture = "{\n  \"b\":1,\n\t\"a\"  :  [ 1,2 ,  3 ],\n  \"permissions\" : { \"allow\":[\"X\"] }\n}\n"

    private let hooks = """
    {
      "hooks": {
        "Stop": [
          { "matcher": "", "hooks": [ { "type": "command", "command": "a.sh" }, { "type": "command", "command": "b.sh" } ] },
          { "hooks": [ { "type": "command", "command": "c.sh" } ] }
        ]
      }
    }

    """

    private func object(_ text: String) throws -> NSDictionary {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary)
    }

    private func stopGroups(_ text: String) throws -> [[String: Any]] {
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
        let hooks = try XCTUnwrap(root["hooks"] as? [String: Any])
        return try XCTUnwrap(hooks["Stop"] as? [[String: Any]])
    }

    func testSetLeavesOtherBytesUnchanged() throws {
        let result = try JSONSplice.apply(.set(keyPath: ["b"], value: .number("2")), to: fixture)
        XCTAssertEqual(result, fixture.replacingOccurrences(of: "\"b\":1", with: "\"b\":2"))
    }

    func testSetOnExistingKeyKeepsUntouchedNumbersTextual() throws {
        let text = "{\"n\": 1.50e+2, \"k\": 0}"
        let result = try JSONSplice.apply(.set(keyPath: ["k"], value: .bool(true)), to: text)
        XCTAssertEqual(result, "{\"n\": 1.50e+2, \"k\": true}")
    }

    func testSetAddsNewKeyAtEndMatchingIndentation() throws {
        let result = try JSONSplice.apply(.set(keyPath: ["z"], value: .string("q")), to: "{\n    \"a\": 1\n}\n")
        XCTAssertEqual(result, "{\n    \"a\": 1,\n    \"z\": \"q\"\n}\n")
    }

    func testSetCreatesNestedObject() throws {
        let result = try JSONSplice.apply(.set(keyPath: ["x", "y", "z"], value: .bool(true)), to: "{\n  \"a\": 1\n}\n")
        let expected = "{\n  \"a\": 1,\n  \"x\": {\n    \"y\": {\n      \"z\": true\n    }\n  }\n}\n"
        XCTAssertEqual(result, expected)
    }

    func testAppendAddsOnce() throws {
        let change = SettingsChange.append(keyPath: ["permissions", "allow"], value: "Y")
        let once = try JSONSplice.apply(change, to: fixture)
        let twice = try JSONSplice.apply(change, to: once)
        XCTAssertEqual(once, twice)
        XCTAssertEqual(once, fixture.replacingOccurrences(of: "[\"X\"]", with: "[\"X\", \"Y\"]"))
    }

    func testAppendCreatesMissingArray() throws {
        let result = try JSONSplice.apply(.append(keyPath: ["permissions", "deny"], value: "Read"), to: "{}\n")
        XCTAssertEqual(result, "{\n  \"permissions\": {\n    \"deny\": [\n      \"Read\"\n    ]\n  }\n}\n")
    }

    func testRemoveHookRemovesOnlyThatHandler() throws {
        let result = try JSONSplice.apply(.removeHook(event: "Stop", command: "a.sh"), to: hooks)
        let handler = "{ \"type\": \"command\", \"command\": \"a.sh\" }, "
        XCTAssertEqual(result, hooks.replacingOccurrences(of: handler, with: ""))
    }

    func testRemoveHookDropsEmptyMatcherGroup() throws {
        let result = try JSONSplice.apply(.removeHook(event: "Stop", command: "c.sh"), to: hooks)
        let groups = try stopGroups(result)
        XCTAssertEqual(groups.count, 1)
        XCTAssertEqual(groups[0]["matcher"] as? String, "")
        XCTAssertFalse(result.contains("c.sh"))
    }

    func testRemoveHookDropsOnlyGroupLeavingEmptyArray() throws {
        let text = "{\"hooks\":{\"Stop\":[{\"hooks\":[{\"command\":\"c.sh\"}]}]}}"
        let result = try JSONSplice.apply(.removeHook(event: "Stop", command: "c.sh"), to: text)
        XCTAssertEqual(result, "{\"hooks\":{\"Stop\":[]}}")
    }

    func testRemoveHookRefusesAmbiguousMatch() {
        let text = hooks.replacingOccurrences(of: "b.sh", with: "a.sh")
        XCTAssertThrowsError(try JSONSplice.apply(.removeHook(event: "Stop", command: "a.sh"), to: text)) {
            XCTAssertEqual($0 as? SpliceError, .ambiguous)
        }
    }

    func testRemoveHookWithNoMatchThrows() {
        XCTAssertThrowsError(try JSONSplice.apply(.removeHook(event: "Stop", command: "zzz"), to: hooks)) {
            XCTAssertEqual($0 as? SpliceError, .noMatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.removeHook(event: "Start", command: "a.sh"), to: hooks)) {
            XCTAssertEqual($0 as? SpliceError, .noMatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.removeHook(event: "Stop", command: "a.sh"), to: "{}")) {
            XCTAssertEqual($0 as? SpliceError, .noMatch)
        }
    }

    func testInverseRoundTrips() throws {
        let cases: [(SettingsChange, String)] = [
            (.set(keyPath: ["b"], value: .number("2")), fixture),
            (.set(keyPath: ["fresh"], value: .array([.string("a"), .object([JSONMember(key: "k", value: .null)])])), fixture),
            (.append(keyPath: ["permissions", "allow"], value: "Y"), fixture),
            (.append(keyPath: ["permissions", "deny"], value: "Y"), fixture),
            (.removeHook(event: "Stop", command: "b.sh"), hooks),
            (.removeHook(event: "Stop", command: "c.sh"), hooks),
        ]
        for (change, original) in cases {
            let after = try JSONSplice.apply(change, to: original)
            let inverse = try XCTUnwrap(JSONSplice.inverse(of: change, in: original))
            let back = try JSONSplice.apply(inverse, to: after)
            if case .append(let path, _) = change, path.last == "deny" {
                let deny = try XCTUnwrap(try object(back)["permissions"] as? NSDictionary)["deny"] as? [Any]
                XCTAssertEqual(deny?.count, 0)
            } else {
                XCTAssertEqual(try object(back), try object(original), "\(change)")
            }
        }
    }

    func testInverseOfRepeatedAppendIsNil() throws {
        let change = SettingsChange.append(keyPath: ["permissions", "allow"], value: "X")
        XCTAssertNil(try JSONSplice.inverse(of: change, in: fixture))
    }

    func testInverseOfSetOnNewKeyRemovesIt() throws {
        let inverse = try JSONSplice.inverse(of: .set(keyPath: ["fresh"], value: .bool(true)), in: fixture)
        XCTAssertEqual(inverse, .unset(keyPath: ["fresh"]))
        let restored = try JSONSplice.inverse(of: .set(keyPath: ["b"], value: .bool(true)), in: fixture)
        XCTAssertEqual(restored, .set(keyPath: ["b"], value: .number("1")))
    }

    func testEmptyFileIsTreatedAsEmptyObject() throws {
        let result = try JSONSplice.apply(.set(keyPath: ["a"], value: .number("1")), to: "")
        XCTAssertEqual(result, "{\n  \"a\": 1\n}\n")
        let blank = try JSONSplice.apply(.set(keyPath: ["a"], value: .number("1")), to: "  \n")
        XCTAssertEqual(blank, result)
    }

    func testWrongTypedParentThrowsAndChangesNothing() {
        let permissions = "{\"permissions\":\"x\"}"
        XCTAssertThrowsError(try JSONSplice.apply(.append(keyPath: ["permissions", "deny"], value: "Read"), to: permissions)) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.set(keyPath: ["permissions", "deny"], value: .bool(true)), to: permissions)) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.removeHook(event: "Stop", command: "a"), to: "{\"hooks\":[]}")) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.append(keyPath: ["a"], value: "x"), to: "{\"a\":{}}")) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
        XCTAssertThrowsError(try JSONSplice.apply(.set(keyPath: ["a"], value: .null), to: "[]")) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
    }

    func testInvalidJSONThrows() {
        for text in ["{oops", "{\"a\":1,}", "{\"a\":01}", "{\"a\":1} x", "[1,2", "{\"a\":\"\u{1}\"}"] {
            XCTAssertThrowsError(try JSONSplice.apply(.set(keyPath: ["a"], value: .null), to: text), text) {
                XCTAssertEqual($0 as? SpliceError, .invalidJSON)
            }
        }
    }

    func testEscapedStringsDecodeForHookMatching() throws {
        let text = "{\"hooks\":{\"Stop\":[{\"hooks\":[{\"command\":\"a \\\"q\\\" \\u00e9\"}]}]}}"
        let result = try JSONSplice.apply(.removeHook(event: "Stop", command: "a \"q\" \u{e9}"), to: text)
        XCTAssertEqual(result, "{\"hooks\":{\"Stop\":[]}}")
    }
}
