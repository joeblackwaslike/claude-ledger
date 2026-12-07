import XCTest
@testable import ClaudeLedger

final class ChangeJournalTests: XCTestCase {
    private var dir: URL!

    override func setUpWithError() throws {
        dir = FileManager.default.temporaryDirectory.appendingPathComponent("ql-journal-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: dir)
    }

    private func pending(file: URL, before: String?, after: String) -> PendingEntry {
        PendingEntry(
            id: UUID(),
            file: file.path,
            change: .set(keyPath: ["a"], value: .number("2")),
            inverse: .set(keyPath: ["a"], value: .number("1")),
            time: Date(timeIntervalSince1970: 1_000),
            state: .pending,
            before: before,
            after: after
        )
    }

    private func journal() -> ChangeJournal {
        ChangeJournal(url: dir.appendingPathComponent("sub/settings-changes.json"))
    }

    func testReconcileMarksDoneWhenFileMatchesAfter() throws {
        let file = dir.appendingPathComponent("s.json")
        try Data("{\"a\":2}".utf8).write(to: file)
        let journal = journal()
        let entry = pending(file: file, before: "{\"a\":1}", after: "{\"a\":2}")
        try journal.begin(entry)
        XCTAssertTrue(try journal.reconcile().isEmpty)
        let stored = try XCTUnwrap(journal.entries.first)
        XCTAssertEqual(stored.state, .done)
        XCTAssertNil(stored.before)
        XCTAssertNil(stored.after)
    }

    func testReconcileDropsWhenFileMatchesBefore() throws {
        let file = dir.appendingPathComponent("s.json")
        try Data("{\"a\":1}".utf8).write(to: file)
        let journal = journal()
        try journal.begin(pending(file: file, before: "{\"a\":1}", after: "{\"a\":2}"))
        XCTAssertTrue(try journal.reconcile().isEmpty)
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testReconcileDropsWhenFileNeverCreated() throws {
        let file = dir.appendingPathComponent("never.json")
        let journal = journal()
        try journal.begin(pending(file: file, before: nil, after: "{\"a\":2}"))
        XCTAssertTrue(try journal.reconcile().isEmpty)
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testReconcileFlagsOtherwise() throws {
        let file = dir.appendingPathComponent("s.json")
        try Data("{\"a\":3}".utf8).write(to: file)
        let journal = journal()
        let entry = pending(file: file, before: "{\"a\":1}", after: "{\"a\":2}")
        try journal.begin(entry)
        let flagged = try journal.reconcile()
        XCTAssertEqual(flagged.map(\.id), [entry.id])
        let stored = try XCTUnwrap(journal.entries.first)
        XCTAssertEqual(stored.state, .needsLook)
        XCTAssertEqual(stored.before, "{\"a\":1}")
        XCTAssertEqual(stored.after, "{\"a\":2}")
    }

    func testFinishCompactsAndKeeps100() throws {
        let file = dir.appendingPathComponent("s.json")
        let journal = journal()
        var ids: [UUID] = []
        for _ in 0..<105 {
            let entry = pending(file: file, before: "{}", after: "{\"a\":2}")
            ids.append(entry.id)
            try journal.begin(entry)
            try journal.finish(id: entry.id)
        }
        XCTAssertEqual(journal.entries.count, 100)
        XCTAssertEqual(journal.entries.map(\.id), Array(ids.suffix(100)))
        XCTAssertTrue(journal.entries.allSatisfy { $0.state == .done && $0.before == nil && $0.after == nil })
    }

    func testEntriesSurviveReload() throws {
        let file = dir.appendingPathComponent("s.json")
        let first = journal()
        let entry = pending(file: file, before: "{}", after: "{\"a\":2}")
        try first.begin(entry)
        try first.finish(id: entry.id)
        XCTAssertEqual(journal().entries.map(\.id), [entry.id])
    }

    func testJournalFileIsOwnerOnly() throws {
        let journal = journal()
        let file = dir.appendingPathComponent("s.json")
        try journal.begin(pending(file: file, before: nil, after: "{}"))
        let url = dir.appendingPathComponent("sub/settings-changes.json")
        let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
        XCTAssertEqual(mode, 0o600)
    }

    func testDiscardRemovesEntry() throws {
        let journal = journal()
        let entry = pending(file: dir.appendingPathComponent("s.json"), before: nil, after: "{}")
        try journal.begin(entry)
        try journal.discard(id: entry.id)
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testFailedBeginLeavesNoInMemoryEntry() throws {
        let blocker = dir.appendingPathComponent("blocker")
        try Data("x".utf8).write(to: blocker)
        let journal = ChangeJournal(url: blocker.appendingPathComponent("sub/j.json"))
        let entry = pending(file: dir.appendingPathComponent("s.json"), before: nil, after: "{}")
        XCTAssertThrowsError(try journal.begin(entry))
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testSaveRemovesItsTempFileWhenTheSyncFails() throws {
        let support = dir.appendingPathComponent("sync-fails")
        let journal = ChangeJournal(url: support.appendingPathComponent("j.json"), fileManager: WriteOnlyFileManager())
        let entry = pending(file: dir.appendingPathComponent("s.json"), before: nil, after: "{}")
        XCTAssertThrowsError(try journal.begin(entry))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: support.path), [])
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testAFailedReconcileSaveRollsBackSoARetryStillFlagsTheEntry() throws {
        let file = dir.appendingPathComponent("s.json")
        try Data("{\"a\":3}".utf8).write(to: file)
        let journal = journal()
        let entry = pending(file: file, before: "{\"a\":1}", after: "{\"a\":2}")
        try journal.begin(entry)
        let support = dir.appendingPathComponent("sub")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: support.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: support.path) }
        XCTAssertThrowsError(try journal.reconcile())
        XCTAssertEqual(journal.entries.map(\.state), [.pending])
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: support.path)
        XCTAssertEqual(try journal.reconcile().map(\.id), [entry.id])
        XCTAssertEqual(journal.entries.map(\.state), [.needsLook])
    }


    func testAnUnreadableJournalRefusesEveryWriteAndIsNotOverwritten() throws {
        let url = dir.appendingPathComponent("j.json")
        let original = Data("[]".utf8)
        try original.write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }
        let journal = ChangeJournal(url: url)
        XCTAssertEqual(journal.loadFailure, .ioFailure(operation: "read", errno: EACCES))
        let entry = pending(file: dir.appendingPathComponent("s.json"), before: nil, after: "{}")
        XCTAssertThrowsError(try journal.begin(entry)) {
            XCTAssertEqual($0 as? SettingsWriterError, .journalUnavailable)
        }
        XCTAssertThrowsError(try journal.discard(id: entry.id))
        XCTAssertThrowsError(try journal.finish(id: entry.id))
        XCTAssertThrowsError(try journal.reconcile())
        XCTAssertThrowsError(try journal.clearNeedsLook(id: entry.id))
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        XCTAssertEqual(try Data(contentsOf: url), original)
    }

    func testAMissingJournalStartsEmptyAndAvailable() throws {
        let journal = ChangeJournal(url: dir.appendingPathComponent("never.json"))
        XCTAssertNil(journal.loadFailure)
        XCTAssertTrue(journal.entries.isEmpty)
    }

    func testACorruptJournalIsMovedAsideAndOverwritesAnEarlierCorruptCopy() throws {
        let url = dir.appendingPathComponent("j.json")
        let aside = url.appendingPathExtension("corrupt")
        try Data("old damage".utf8).write(to: aside)
        try Data("{not json".utf8).write(to: url)
        let journal = ChangeJournal(url: url)
        XCTAssertTrue(journal.entries.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
        XCTAssertEqual(String(decoding: try Data(contentsOf: aside), as: UTF8.self), "{not json")
        XCTAssertTrue(journal.recoveredFromCorruption)
        XCTAssertNil(journal.loadFailure)
    }

    func testAHealthyOrMissingJournalIsNotFlaggedAsRecovered() throws {
        XCTAssertFalse(ChangeJournal(url: dir.appendingPathComponent("missing.json")).recoveredFromCorruption)
        let url = dir.appendingPathComponent("ok.json")
        try Data("[]".utf8).write(to: url)
        XCTAssertFalse(ChangeJournal(url: url).recoveredFromCorruption)
    }

    func testACorruptJournalThatCannotBeMovedAsideIsTreatedAsUnreadable() throws {
        let url = dir.appendingPathComponent("j.json")
        try Data("{not json".utf8).write(to: url)
        let journal = ChangeJournal(url: url, fileManager: ImmovableFileManager())
        XCTAssertFalse(journal.recoveredFromCorruption)
        XCTAssertNotNil(journal.loadFailure)
        XCTAssertThrowsError(try journal.begin(pending(file: dir.appendingPathComponent("s.json"), before: nil, after: "{}"))) {
            XCTAssertEqual($0 as? SettingsWriterError, .journalUnavailable)
        }
        XCTAssertEqual(String(decoding: try Data(contentsOf: url), as: UTF8.self), "{not json")
    }
}

private final class ImmovableFileManager: FileManager {
    override func moveItem(at srcURL: URL, to dstURL: URL) throws {
        throw CocoaError(.fileWriteNoPermission)
    }
}

private final class WriteOnlyFileManager: FileManager {
    override func createFile(atPath path: String, contents data: Data?, attributes attr: [FileAttributeKey: Any]? = nil) -> Bool {
        super.createFile(atPath: path, contents: data, attributes: [.posixPermissions: 0o200])
    }
}
