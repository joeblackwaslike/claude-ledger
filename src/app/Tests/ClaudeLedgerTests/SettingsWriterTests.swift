import XCTest
@testable import ClaudeLedger

final class SettingsWriterTests: XCTestCase {
    private var root: URL!
    private var backups: URL!
    private var journal: ChangeJournal!
    private var writer: SettingsWriter!
    private let fm = FileManager.default

    override func setUpWithError() throws {
        root = fm.temporaryDirectory.appendingPathComponent("ql-writer-\(UUID().uuidString)")
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        backups = root.appendingPathComponent("backups")
        journal = ChangeJournal(url: root.appendingPathComponent("support/settings-changes.json"))
        writer = SettingsWriter(backupDir: backups, journal: journal)
    }

    override func tearDownWithError() throws {
        try? fm.removeItem(at: root)
    }

    private func write(_ text: String, to url: URL, mode: Int = 0o644) throws {
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: url)
        try fm.setAttributes([.posixPermissions: mode], ofItemAtPath: url.path)
    }

    private func read(_ url: URL) throws -> String {
        String(decoding: try Data(contentsOf: url), as: UTF8.self)
    }

    private func hash(_ url: URL) throws -> String {
        SettingsWriter.sha256Hex(try Data(contentsOf: url))
    }

    private func mode(_ url: URL) throws -> Int? {
        try fm.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    }

    private let setB = SettingsChange.set(keyPath: ["b"], value: .number("2"))

    func testSha256MatchesKnownVector() {
        XCTAssertEqual(
            SettingsWriter.sha256Hex(Data("abc".utf8)),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        )
    }

    func testAppliesAndRecordsDoneEntry() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\n  \"a\": 1\n}\n", to: file)
        let entry = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertEqual(try read(file), "{\n  \"a\": 1,\n  \"b\": 2\n}\n")
        XCTAssertEqual(entry.state, .done)
        XCTAssertNil(entry.before)
        XCTAssertEqual(journal.entries.map(\.id), [entry.id])
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".tmp") }, [])
    }

    func testRefusesOnHashMismatch() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: "deadbeef", allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .hashMismatch)
        }
        XCTAssertEqual(try read(file), "{}")
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testNilExpectedHashRequiresMissingFile() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: nil, allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .hashMismatch)
        }
        let missing = root.appendingPathComponent("gone.json")
        XCTAssertThrowsError(try writer.apply(setB, target: missing, expectedHash: "abc", allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .hashMismatch)
        }
    }

    func testRefusesInvalidJSON() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{oops", to: file)
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .invalidJSON)
        }
        XCTAssertEqual(try read(file), "{oops")
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testWrongTypedParentWritesNothing() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"permissions\":\"x\"}", to: file)
        let change = SettingsChange.append(keyPath: ["permissions", "deny"], value: "Read")
        XCTAssertThrowsError(try writer.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SpliceError, .typeMismatch)
        }
        XCTAssertEqual(try read(file), "{\"permissions\":\"x\"}")
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testAlreadyAppliedChangeThrowsNoChange() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"b\":2}", to: file)
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .noChange)
        }
    }

    func testWritesThroughUserSymlinkAndKeepsTheLink() throws {
        let real = root.appendingPathComponent("dotfiles/settings.json")
        try write("{\"a\":1}", to: real)
        let link = root.appendingPathComponent("home/settings.json")
        try fm.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: link, withDestinationURL: real)
        let entry = try writer.apply(setB, target: link, expectedHash: try hash(real), allowSymlink: true)
        XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: link.path), real.path)
        XCTAssertEqual(try read(real), "{\"a\":1, \"b\": 2}")
        XCTAssertEqual(URL(fileURLWithPath: entry.file).resolvingSymlinksInPath().path, real.resolvingSymlinksInPath().path)
    }

    func testRefusesSymlinkedProjectFile() throws {
        let real = root.appendingPathComponent("elsewhere/settings.local.json")
        try write("{}", to: real)
        let link = root.appendingPathComponent("proj/.claude/settings.local.json")
        try fm.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: link, withDestinationURL: real)
        XCTAssertThrowsError(try writer.apply(setB, target: link, expectedHash: try hash(real), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .symlinkRefused)
        }
        XCTAssertEqual(try read(real), "{}")
    }

    func testRefusesSymlinkedProjectFolder() throws {
        let realDir = root.appendingPathComponent("elsewhere")
        try write("{}", to: realDir.appendingPathComponent("settings.local.json"))
        let proj = root.appendingPathComponent("proj")
        try fm.createDirectory(at: proj, withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: proj.appendingPathComponent(".claude"), withDestinationURL: realDir)
        let target = proj.appendingPathComponent(".claude/settings.local.json")
        XCTAssertThrowsError(try writer.apply(setB, target: target, expectedHash: try hash(target), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .symlinkRefused)
        }
        XCTAssertEqual(try read(realDir.appendingPathComponent("settings.local.json")), "{}")
    }

    func testCreatesMissingLocalFileAndFolder() throws {
        let target = root.appendingPathComponent("proj/.claude/settings.local.json")
        let entry = try writer.apply(setB, target: target, expectedHash: nil, allowSymlink: false)
        XCTAssertEqual(try read(target), "{\n  \"b\": 2\n}\n")
        XCTAssertEqual(try mode(target), 0o600)
        XCTAssertNil(entry.before)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testBackupIsOwnerOnlyAndPrunedTo20() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        for i in 0..<25 {
            let change = SettingsChange.set(keyPath: ["k\(i)"], value: .number("\(i)"))
            _ = try writer.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false)
        }
        let names = try fm.contentsOfDirectory(atPath: backups.path)
        XCTAssertEqual(names.count, 20)
        for name in names {
            XCTAssertEqual(try mode(backups.appendingPathComponent(name)), 0o600)
        }
        XCTAssertEqual(try mode(backups), 0o700)
        let newest = try names.sorted().last.map { try read(backups.appendingPathComponent($0)) }
        XCTAssertTrue(try XCTUnwrap(newest).contains("\"k23\""))
        XCTAssertFalse(try XCTUnwrap(newest).contains("\"k24\""))
    }

    func testBackupsArePrunedPerTargetFile() throws {
        let one = root.appendingPathComponent("one.json")
        let two = root.appendingPathComponent("two.json")
        try write("{}", to: one)
        try write("{}", to: two)
        _ = try writer.apply(setB, target: one, expectedHash: try hash(one), allowSymlink: false)
        for i in 0..<21 {
            let change = SettingsChange.set(keyPath: ["k\(i)"], value: .null)
            _ = try writer.apply(change, target: two, expectedHash: try hash(two), allowSymlink: false)
        }
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: backups.path).count, 21)
    }

    func testKeepsOriginalFileMode() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file, mode: 0o640)
        _ = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertEqual(try mode(file), 0o640)
    }

    func testUndoRestoresOneKeyAndKeepsLaterEdits() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\n  \"a\": 1\n}\n", to: file)
        let entry = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        let edited = try JSONSplice.apply(.set(keyPath: ["c"], value: .number("3")), to: try read(file))
        try write(edited, to: file)
        try writer.undo(id: entry.id)
        XCTAssertEqual(try read(file), "{\n  \"a\": 1,\n  \"c\": 3\n}\n")
        XCTAssertFalse(journal.entries.contains { $0.id == entry.id })
        XCTAssertEqual(journal.entries.count, 1)
    }

    func testUndoRestoresPreviousValueOfExistingKey() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"b\": 1, \"z\": 0}", to: file)
        let entry = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: entry.id)
        XCTAssertEqual(try read(file), "{\"b\": 1, \"z\": 0}")
    }

    func testUndoRefusesWhenValueChanged() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\": 1}", to: file)
        let entry = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        try write(try read(file).replacingOccurrences(of: "\"b\": 2", with: "\"b\": 9"), to: file)
        XCTAssertThrowsError(try writer.undo(id: entry.id)) {
            XCTAssertEqual($0 as? SettingsWriterError, .undoRefused(current: .number("9"), recorded: .number("2")))
        }
        XCTAssertTrue(try read(file).contains("\"b\": 9"))
        XCTAssertTrue(journal.entries.contains { $0.id == entry.id })
    }

    func testUndoOfHookRemovalRestoresHandler() throws {
        let file = root.appendingPathComponent("settings.json")
        let text = "{\"hooks\":{\"Stop\":[{\"matcher\":\"m\",\"hooks\":[{\"type\":\"command\",\"command\":\"only.sh\"}]}]}}"
        try write(text, to: file)
        let entry = try writer.apply(.removeHook(event: "Stop", command: "only.sh"), target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertFalse(try read(file).contains("only.sh"))
        try writer.undo(id: entry.id)
        let restored = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(try read(file).utf8)) as? NSDictionary)
        let original = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary)
        XCTAssertEqual(restored, original)
    }

    func testUndoOfAppendRemovesEntry() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"permissions\":{\"deny\":[\"A\"]}}", to: file)
        let entry = try writer.apply(.append(keyPath: ["permissions", "deny"], value: "B"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: entry.id)
        XCTAssertEqual(try read(file), "{\"permissions\":{\"deny\":[\"A\"]}}")
    }

    func testPreservesLeadingBOMAndRoundTripsThroughUndo() throws {
        let file = root.appendingPathComponent("settings.json")
        let original = Data([0xEF, 0xBB, 0xBF]) + Data("{\"a\":1}".utf8)
        try original.write(to: file)
        let entry = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        let written = try Data(contentsOf: file)
        XCTAssertEqual(Array(written.prefix(3)), [0xEF, 0xBB, 0xBF])
        XCTAssertEqual(String(decoding: written.dropFirst(3), as: UTF8.self), "{\"a\":1, \"b\": 2}")
        try writer.undo(id: entry.id)
        XCTAssertEqual(try Data(contentsOf: file), original)
    }

    func testRefusesDanglingSymlinkAndKeepsTheLink() throws {
        let link = root.appendingPathComponent("home/settings.json")
        try fm.createDirectory(at: link.deletingLastPathComponent(), withIntermediateDirectories: true)
        let missing = root.appendingPathComponent("nowhere/settings.json")
        try fm.createSymbolicLink(at: link, withDestinationURL: missing)
        XCTAssertThrowsError(try writer.apply(setB, target: link, expectedHash: nil, allowSymlink: true)) {
            XCTAssertEqual($0 as? SettingsWriterError, .danglingSymlink)
        }
        XCTAssertEqual(try fm.destinationOfSymbolicLink(atPath: link.path), missing.path)
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testUndoRefusedWhenProjectFolderBecameSymlink() throws {
        let target = root.appendingPathComponent("proj/.claude/settings.local.json")
        let entry = try writer.apply(setB, target: target, expectedHash: nil, allowSymlink: false)
        let folder = root.appendingPathComponent("proj/.claude")
        let moved = root.appendingPathComponent("moved")
        try fm.moveItem(at: folder, to: moved)
        try fm.createSymbolicLink(at: folder, withDestinationURL: moved)
        XCTAssertThrowsError(try writer.undo(id: entry.id)) {
            XCTAssertEqual($0 as? SettingsWriterError, .symlinkRefused)
        }
        XCTAssertTrue(try read(moved.appendingPathComponent("settings.local.json")).contains("\"b\""))
    }

    func testUndoRefusedForUnknownOrPendingEntry() throws {
        XCTAssertThrowsError(try writer.undo(id: UUID())) {
            XCTAssertEqual($0 as? SettingsWriterError, .undoUnavailable)
        }
        let file = root.appendingPathComponent("settings.json")
        try write("{\"b\":2}", to: file)
        let pending = JournalEntry(
            id: UUID(), file: file.path, change: setB, inverse: .unset(keyPath: ["b"]), time: Date(),
            state: .pending, before: "{}", after: "{\"b\":2}"
        )
        try journal.begin(pending)
        XCTAssertThrowsError(try writer.undo(id: pending.id)) {
            XCTAssertEqual($0 as? SettingsWriterError, .undoUnavailable)
        }
        XCTAssertEqual(try read(file), "{\"b\":2}")
    }

    func testRehashRightBeforeRenameRefusesAChangedFile() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\":1}", to: file)
        var raced = 0
        let racy = SettingsWriter(backupDir: backups, journal: journal, onStage: { stage in
            guard stage == .beforeRename else { return }
            raced += 1
            try? Data("{\"a\":2}".utf8).write(to: file)
        })
        XCTAssertThrowsError(try racy.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .hashMismatch)
        }
        XCTAssertEqual(try read(file), "{\"a\":2}")
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".tmp") }, [])
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertEqual(raced, 1)
    }

    func testUndoRefusedWhenAHookRemovedHereIsBackByHand() throws {
        let file = root.appendingPathComponent("settings.json")
        let removed = "{\"hooks\":{\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"only.sh\"}]}]}}"
        try write(removed, to: file)
        let entry = try writer.apply(.removeHook(event: "Stop", command: "only.sh"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try write(removed, to: file)
        let before = try read(file)
        XCTAssertThrowsError(try writer.undo(id: entry.id)) {
            guard case .undoRefused? = $0 as? SettingsWriterError else { return XCTFail("\($0)") }
        }
        XCTAssertEqual(try read(file), before)
        XCTAssertTrue(journal.entries.contains { $0.id == entry.id })
    }

    func testUndoRefusedWhenAnAppendedEntryWasDeletedByHand() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"permissions\":{\"deny\":[\"A\"]}}", to: file)
        let entry = try writer.apply(.append(keyPath: ["permissions", "deny"], value: "B"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try write("{\"permissions\":{\"deny\":[\"A\"]}}", to: file)
        XCTAssertThrowsError(try writer.undo(id: entry.id)) {
            guard case .undoRefused? = $0 as? SettingsWriterError else { return XCTFail("\($0)") }
        }
        XCTAssertEqual(try read(file), "{\"permissions\":{\"deny\":[\"A\"]}}")
    }

    func testUndoOfUnsetRefusedWhenTheKeyCameBack() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\": 1, \"b\": 2}", to: file)
        let entry = try writer.apply(.unset(keyPath: ["b"]), target: file, expectedHash: try hash(file), allowSymlink: false)
        try write("{\"a\": 1, \"b\": 7}", to: file)
        XCTAssertThrowsError(try writer.undo(id: entry.id)) {
            XCTAssertEqual($0 as? SettingsWriterError, .undoRefused(current: .number("7"), recorded: nil))
        }
        XCTAssertEqual(try read(file), "{\"a\": 1, \"b\": 7}")
    }

    func testUndoOfASetOnAMissingNestedPathPrunesTheCreatedAncestors() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\": {\"keep\": 1}}", to: file)
        let change = SettingsChange.set(keyPath: ["a", "b", "c"], value: .number("5"))
        let entry = try writer.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertEqual(entry.inverse, .unsetPruning(keyPath: ["a", "b", "c"], createdFrom: 1))
        try writer.undo(id: entry.id)
        XCTAssertEqual(try read(file), "{\"a\": {\"keep\": 1}}")
    }

    func testUndoOfANestedSetKeepsAnExternallyAddedSiblingOfACreatedParent() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let change = SettingsChange.set(keyPath: ["permissions", "defaultMode"], value: .string("plan"))
        let entry = try writer.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false)
        let edited = try JSONSplice.apply(.append(keyPath: ["permissions", "deny"], value: "Read"), to: try read(file))
        try write(edited, to: file)
        try writer.undo(id: entry.id)
        XCTAssertEqual(try JSONSplice.value(at: ["permissions", "deny"], in: try read(file)), .array([.string("Read")]))
        XCTAssertNil(try JSONSplice.value(at: ["permissions", "defaultMode"], in: try read(file)))
    }

    func testUndoOfANestedSetKeepsLaterSiblingsAtEveryCreatedLevel() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\":{\"keep\":1}}", to: file)
        let entry = try writer.apply(.set(keyPath: ["a", "b", "c"], value: .number("5")), target: file, expectedHash: try hash(file), allowSymlink: false)
        let edited = try JSONSplice.apply(.set(keyPath: ["a", "b", "d"], value: .number("6")), to: try read(file))
        try write(edited, to: file)
        try writer.undo(id: entry.id)
        let text = try read(file)
        XCTAssertEqual(try JSONSplice.value(at: ["a", "b", "d"], in: text), .number("6"))
        XCTAssertEqual(try JSONSplice.value(at: ["a", "keep"], in: text), .number("1"))
        XCTAssertNil(try JSONSplice.value(at: ["a", "b", "c"], in: text))
    }

    func testUndoOfANestedSetWithNoLaterEditsRestoresTheOriginalBytes() throws {
        let file = root.appendingPathComponent("settings.json")
        for original in ["{}", "{\n  \"a\": {\n    \"keep\": 1\n  }\n}\n"] {
            try write(original, to: file)
            let entry = try writer.apply(.set(keyPath: ["a", "b", "c"], value: .number("5")), target: file, expectedHash: try hash(file), allowSymlink: false)
            try writer.undo(id: entry.id)
            XCTAssertEqual(try read(file), original)
        }
    }

    func testUnreadableTargetIsNotTreatedAsMissing() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\":1}", to: file, mode: 0o000)
        defer { try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path) }
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: nil, allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .ioFailure(operation: "read", errno: EACCES))
        }
        try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        XCTAssertEqual(try read(file), "{\"a\":1}")
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testAnUnavailableJournalBlocksTheWriteBeforeAnythingIsTouched() throws {
        let url = root.appendingPathComponent("support/settings-changes.json")
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("[]".utf8).write(to: url)
        try fm.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }
        let blocked = SettingsWriter(backupDir: backups, journal: ChangeJournal(url: url))
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        XCTAssertThrowsError(try blocked.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .journalUnavailable)
        }
        XCTAssertEqual(try read(file), "{}")
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testASpliceThatProducesInvalidJSONWritesNothing() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\":1}", to: file)
        XCTAssertThrowsError(try writer.apply(.set(keyPath: ["b"], value: .number("NaN")), target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .invalidJSON)
        }
        XCTAssertEqual(try read(file), "{\"a\":1}")
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testDuplicateMemberNamesOnTheEditedPathAreRefused() throws {
        let file = root.appendingPathComponent("settings.json")
        let cases: [(String, SettingsChange)] = [
            ("{\"b\":1,\"b\":2}", .unset(keyPath: ["b"])),
            ("{\"b\":1,\"b\":2}", .set(keyPath: ["c"], value: .number("3"))),
            ("{\"a\":{\"x\":1,\"x\":2}}", .set(keyPath: ["a", "y"], value: .number("3"))),
            ("{\"hooks\":{\"Stop\":[],\"Stop\":[]}}", .removeHook(event: "Stop", command: "x.sh")),
        ]
        for (text, change) in cases {
            try write(text, to: file)
            XCTAssertThrowsError(try writer.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false)) {
                XCTAssertEqual($0 as? SettingsWriterError, .invalidJSON, text)
            }
            XCTAssertEqual(try read(file), text)
        }
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(fm.fileExists(atPath: backups.path))
    }

    func testDuplicateMemberNamesOffTheEditedPathAreAllowed() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"other\":{\"x\":1,\"x\":2},\"a\":1}", to: file)
        XCTAssertNoThrow(try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false))
    }


    func testUndoOfARestoredHookIsRefusedWhenTheHandlerWasEditedSince() throws {
        let file = root.appendingPathComponent("settings.json")
        let text = "{\"hooks\":{\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"only.sh\",\"timeout\":5}]}]}}"
        try write(text, to: file)
        let removed = try writer.apply(.removeHook(event: "Stop", command: "only.sh"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: removed.id)
        let restoreEntry = try XCTUnwrap(journal.entries.last)
        guard case .restoreHook = restoreEntry.change else { return XCTFail("\(restoreEntry.change)") }
        try write(try read(file).replacingOccurrences(of: "\"timeout\": 5", with: "\"timeout\": 9").replacingOccurrences(of: "\"timeout\":5", with: "\"timeout\":9"), to: file)
        let edited = try read(file)
        XCTAssertTrue(edited.contains("9"))
        XCTAssertThrowsError(try writer.undo(id: restoreEntry.id)) {
            guard case .undoRefused? = $0 as? SettingsWriterError else { return XCTFail("\($0)") }
        }
        XCTAssertEqual(try read(file), edited)
        XCTAssertTrue(journal.entries.contains { $0.id == restoreEntry.id })
    }

    func testUndoOfARestoredHookStillWorksWhenNothingChanged() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"hooks\":{\"Stop\":[{\"hooks\":[{\"type\":\"command\",\"command\":\"only.sh\",\"timeout\":5}]}]}}", to: file)
        let removed = try writer.apply(.removeHook(event: "Stop", command: "only.sh"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: removed.id)
        let restoreEntry = try XCTUnwrap(journal.entries.last)
        XCTAssertNoThrow(try writer.undo(id: restoreEntry.id))
        XCTAssertFalse(try read(file).contains("only.sh"))
    }

    func testUndoOfAnEntryRemovalIsRefusedWhenTheEntryIsBackByHand() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"permissions\":{\"deny\":[\"A\"]}}", to: file)
        let appended = try writer.apply(.append(keyPath: ["permissions", "deny"], value: "B"), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: appended.id)
        let removalEntry = try XCTUnwrap(journal.entries.last)
        guard case .removeEntry = removalEntry.change else { return XCTFail("\(removalEntry.change)") }
        let back = "{\"permissions\":{\"deny\":[\"A\", \"B\"]}}"
        try write(back, to: file)
        XCTAssertThrowsError(try writer.undo(id: removalEntry.id)) {
            guard case .undoRefused? = $0 as? SettingsWriterError else { return XCTFail("\($0)") }
        }
        XCTAssertEqual(try read(file), back)
    }


    func testAReadOnlyTargetIsUpdatedAndStaysReadOnly() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{\"a\":1}", to: file, mode: 0o444)
        _ = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertEqual(try read(file), "{\"a\":1, \"b\": 2}")
        XCTAssertEqual(try mode(file), 0o444)
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".tmp") }, [])
    }


    func testAProjectFolderSwappedForASymlinkAfterResolveIsNotWrittenThrough() throws {
        let project = root.appendingPathComponent("proj")
        let target = project.appendingPathComponent(".claude/settings.local.json")
        let outside = root.appendingPathComponent("outside")
        try write("{}", to: target)
        try write("{}", to: outside.appendingPathComponent("settings.local.json"))
        let swapping = SettingsWriter(backupDir: backups, journal: journal, onStage: { [fm] stage in
            guard stage == .resolved else { return }
            try? fm.moveItem(at: project.appendingPathComponent(".claude"), to: project.appendingPathComponent("moved"))
            try? fm.createSymbolicLink(at: project.appendingPathComponent(".claude"), withDestinationURL: outside)
        })
        XCTAssertThrowsError(try swapping.apply(setB, target: target, expectedHash: SettingsWriter.sha256Hex(Data("{}".utf8)), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .symlinkRefused)
        }
        XCTAssertEqual(try read(outside.appendingPathComponent("settings.local.json")), "{}")
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: outside.path), ["settings.local.json"])
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testAProjectFolderSwappedForASymlinkJustBeforeTheRenameStillWritesOnlyTheOriginalFolder() throws {
        let project = root.appendingPathComponent("proj")
        let target = project.appendingPathComponent(".claude/settings.local.json")
        let outside = root.appendingPathComponent("outside")
        try write("{}", to: target)
        try write("{}", to: outside.appendingPathComponent("settings.local.json"))
        let swapping = SettingsWriter(backupDir: backups, journal: journal, onStage: { [fm] stage in
            guard stage == .beforeRename else { return }
            try? fm.moveItem(at: project.appendingPathComponent(".claude"), to: project.appendingPathComponent("moved"))
            try? fm.createSymbolicLink(at: project.appendingPathComponent(".claude"), withDestinationURL: outside)
        })
        _ = try? swapping.apply(setB, target: target, expectedHash: SettingsWriter.sha256Hex(Data("{}".utf8)), allowSymlink: false)
        XCTAssertEqual(try read(outside.appendingPathComponent("settings.local.json")), "{}")
        XCTAssertEqual(try fm.contentsOfDirectory(atPath: outside.path), ["settings.local.json"])
    }


    func testUndoOfAPruningUnsetIsRefusedWhenTheLeafCameBack() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let applied = try writer.apply(.set(keyPath: ["a", "b", "c"], value: .number("5")), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: applied.id)
        let pruneEntry = try XCTUnwrap(journal.entries.last)
        guard case .unsetPruning = pruneEntry.change else { return XCTFail("\(pruneEntry.change)") }
        let edited = "{\"a\":{\"b\":{\"c\":9}}}"
        try write(edited, to: file)
        XCTAssertThrowsError(try writer.undo(id: pruneEntry.id)) {
            XCTAssertEqual($0 as? SettingsWriterError, .undoRefused(current: .number("9"), recorded: nil))
        }
        XCTAssertEqual(try read(file), edited)
    }

    func testUndoOfAPruningUnsetAllowsLaterSiblings() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let applied = try writer.apply(.set(keyPath: ["a", "b", "c"], value: .number("5")), target: file, expectedHash: try hash(file), allowSymlink: false)
        try writer.undo(id: applied.id)
        let pruneEntry = try XCTUnwrap(journal.entries.last)
        try write("{\"a\":{\"b\":{\"d\":1}}}", to: file)
        try writer.undo(id: pruneEntry.id)
        XCTAssertEqual(try JSONSplice.value(at: ["a", "b", "c"], in: try read(file)), .number("5"))
        XCTAssertEqual(try JSONSplice.value(at: ["a", "b", "d"], in: try read(file)), .number("1"))
    }


    func testBackupPruningFailureDoesNotBlockTheChange() throws {
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let stubborn = StubbornRemoveFileManager(guarding: backups.path)
        let tolerant = SettingsWriter(backupDir: backups, journal: journal, fileManager: stubborn)
        for i in 0..<23 {
            let change = SettingsChange.set(keyPath: ["k\(i)"], value: .number("\(i)"))
            XCTAssertNoThrow(try tolerant.apply(change, target: file, expectedHash: try hash(file), allowSymlink: false))
        }
        XCTAssertTrue(try read(file).contains("\"k22\""))
        XCTAssertGreaterThan(stubborn.refusals, 0)
    }

    func testIoFailureNamesTheOperationAndErrnoButNoPath() throws {
        let support = root.appendingPathComponent("support")
        try fm.createDirectory(at: support, withIntermediateDirectories: true)
        try fm.setAttributes([.posixPermissions: 0o500], ofItemAtPath: support.path)
        defer { try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: support.path) }
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        XCTAssertThrowsError(try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)) {
            XCTAssertEqual($0 as? SettingsWriterError, .ioFailure(operation: "create-journal-temp", errno: EACCES))
            XCTAssertFalse(String(describing: $0).contains(root.path))
        }
        XCTAssertEqual(try read(file), "{}")
    }

    func testJournalFinishFailureStillReportsTheWriteAndFlagsTheJournalStale() throws {
        let failing = FailingFinishJournal(url: root.appendingPathComponent("support2/j.json"))
        var lines: [String] = []
        let writer = SettingsWriter(backupDir: backups, journal: failing, log: { lines.append($0) })
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let result = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertTrue(result.journalStale)
        XCTAssertEqual(result.state, .pending)
        XCTAssertEqual(try read(file), "{\n  \"b\": 2\n}")
        XCTAssertEqual(failing.entries.map(\.state), [.pending])
        XCTAssertEqual(lines, ["settings journal stale after apply"])
    }

    func testUndoStillSucceedsAndFlagsTheJournalStaleWhenDiscardFails() throws {
        let failing = FailingDiscardJournal(url: root.appendingPathComponent("support3/j.json"))
        var lines: [String] = []
        let writer = SettingsWriter(backupDir: backups, journal: failing, log: { lines.append($0) })
        let file = root.appendingPathComponent("settings.json")
        try write("{}", to: file)
        let applied = try writer.apply(setB, target: file, expectedHash: try hash(file), allowSymlink: false)
        XCTAssertFalse(applied.journalStale)
        let undone = try writer.undo(id: applied.id)
        XCTAssertTrue(undone.journalStale)
        XCTAssertEqual(try read(file), "{}")
        XCTAssertEqual(lines, ["settings journal stale after undo"])
        XCTAssertFalse(lines.joined().contains(root.path))
    }

}

private final class FailingDiscardJournal: ChangeJournal {
    override func discard(id: UUID) throws {
        throw SettingsWriterError.ioFailure(operation: "discard", errno: 0)
    }
}

private final class FailingFinishJournal: ChangeJournal {
    override func finish(id: UUID) throws {
        throw SettingsWriterError.ioFailure(operation: "finish", errno: 0)
    }
}

private final class StubbornRemoveFileManager: FileManager {
    let guarded: String
    private(set) var refusals = 0

    init(guarding guarded: String) {
        self.guarded = guarded
        super.init()
    }

    override func removeItem(at url: URL) throws {
        if url.path.hasPrefix(guarded) {
            refusals += 1
            throw CocoaError(.fileWriteNoPermission)
        }
        try super.removeItem(at: url)
    }
}
