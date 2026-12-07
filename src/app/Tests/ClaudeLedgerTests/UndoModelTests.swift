import XCTest
@testable import ClaudeLedger

@MainActor
final class UndoModelTests: XCTestCase {
    private var root: URL!
    private var file: URL!
    private var journal: ChangeJournal!
    private var writer: SettingsWriter!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ql-undo-\(UUID().uuidString.prefix(8))")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        file = root.appendingPathComponent("settings.local.json")
        try Data("{\n  \"model\": \"x\"\n}\n".utf8).write(to: file)
        journal = ChangeJournal(url: root.appendingPathComponent("changes.json"))
        writer = SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: journal)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    private func applyOne(_ key: String) throws {
        let hash = SettingsWriter.sha256Hex(try Data(contentsOf: file))
        try writer.apply(.set(keyPath: [key], value: .bool(false)), target: file, expectedHash: hash, allowSymlink: false)
    }

    func testAnUnreadableJournalSaysHistoryCantBeReadAndNamesTheBackupFolder() throws {
        let url = root.appendingPathComponent("locked.json")
        try Data("[]".utf8).write(to: url)
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: url.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path) }
        let locked = ChangeJournal(url: url)
        let model = UndoModel(journal: locked, writer: SettingsWriter(backupDir: root.appendingPathComponent("settings-backups"), journal: locked))
        XCTAssertEqual(model.notice, "Undo history can't be read. Changes still have backups in settings-backups.")
        XCTAssertFalse(model.notice?.contains(root.path) == true)
    }

    func testARecoveredJournalSaysHistoryWasResetAndBackupsRemain() throws {
        let url = root.appendingPathComponent("damaged.json")
        try Data("not json".utf8).write(to: url)
        let damaged = ChangeJournal(url: url)
        let model = UndoModel(journal: damaged, writer: SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: damaged))
        XCTAssertEqual(model.notice, "Undo history was damaged and has been reset; earlier changes still have backups.")
    }

    func testAGenuinelyEmptyJournalHasNoNotice() {
        let model = UndoModel(journal: journal, writer: writer)
        XCTAssertNil(model.notice)
        XCTAssertTrue(model.rows.isEmpty)
    }

    func testUndoTellsTheUserWhenTheJournalCouldNotBeUpdated() throws {
        let stale = DiscardFailingJournal(url: root.appendingPathComponent("stale.json"))
        let staleWriter = SettingsWriter(backupDir: root.appendingPathComponent("backups"), journal: stale, log: { _ in })
        let hash = SettingsWriter.sha256Hex(try Data(contentsOf: file))
        try staleWriter.apply(.set(keyPath: ["a"], value: .bool(false)), target: file, expectedHash: hash, allowSymlink: false)
        var changed = 0
        let model = UndoModel(journal: stale, writer: staleWriter, didChange: { changed += 1 })
        let id = model.rows[0].id
        model.undo(id)
        XCTAssertEqual(changed, 1)
        XCTAssertEqual(model.errors[id], SettingsWriterError.staleJournalMessage)
    }

    func testListsNewestFirstAndUndoRestoresAndNotifies() throws {
        try applyOne("includeGitInstructions")
        try applyOne("autoMemoryEnabled")
        var changed = 0
        let model = UndoModel(journal: journal, writer: writer, didChange: { changed += 1 })
        XCTAssertEqual(model.rows.map(\.title), ["Set autoMemoryEnabled to false", "Set includeGitInstructions to false"])
        model.undo(model.rows[0].id)
        XCTAssertEqual(changed, 1)
        XCTAssertEqual(model.rows.map(\.title), ["Cleared autoMemoryEnabled", "Set includeGitInstructions to false"])
        XCTAssertFalse(try String(contentsOf: file, encoding: .utf8).contains("autoMemoryEnabled"))
    }

    func testUndoErrorStaysInlineWhenTheSettingChanged() throws {
        try applyOne("includeGitInstructions")
        try Data("{\n  \"includeGitInstructions\": true\n}\n".utf8).write(to: file)
        var changed = 0
        let model = UndoModel(journal: journal, writer: writer, didChange: { changed += 1 })
        let id = model.rows[0].id
        model.undo(id)
        XCTAssertEqual(changed, 0)
        XCTAssertTrue(model.errors[id]?.hasPrefix("Can't undo") == true, model.errors[id] ?? "")
        XCTAssertEqual(model.rows.count, 1)
    }

    func testNeedsLookEntriesAreFlaggedAndNotUndoable() throws {
        let entry = JournalEntry(
            id: UUID(), file: file.path, change: .set(keyPath: ["a"], value: .bool(false)), inverse: nil,
            time: Date(), state: .pending, before: "x", after: "y"
        )
        try journal.begin(entry)
        _ = try journal.reconcile()
        let model = UndoModel(journal: journal, writer: writer)
        XCTAssertEqual(model.rows.map(\.needsLook), [true])
        XCTAssertEqual(model.rows.map(\.canUndo), [false])
    }

    func testClearingANeedsLookEntryDropsItAndItsFileText() throws {
        let entry = JournalEntry(
            id: UUID(), file: file.path, change: .set(keyPath: ["a"], value: .bool(false)), inverse: nil,
            time: Date(), state: .pending, before: "TOKEN-before", after: "TOKEN-after"
        )
        try journal.begin(entry)
        _ = try journal.reconcile()
        let model = UndoModel(journal: journal, writer: writer)
        model.clear(model.rows[0].id)
        XCTAssertTrue(model.rows.isEmpty)
        let stored = try String(contentsOf: root.appendingPathComponent("changes.json"), encoding: .utf8)
        XCTAssertFalse(stored.contains("TOKEN"))
        XCTAssertTrue(ChangeJournal(url: root.appendingPathComponent("changes.json")).entries.isEmpty)
    }

    func testClearLeavesDoneAndPendingEntriesAlone() throws {
        try applyOne("includeGitInstructions")
        let model = UndoModel(journal: journal, writer: writer)
        model.clear(model.rows[0].id)
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertTrue(model.rows[0].canUndo)
    }

    func testSheetTextSurvivesUntrustedSavings() {
        func text(_ saving: Double) -> String {
            ValidatedPlan(
                tipId: "t", scope: "user", target: file, change: .set(keyPath: ["a"], value: .bool(false)),
                fileHash: nil, before: nil, after: nil, saving: saving, warning: nil, gitignored: nil, allowSymlink: true
            ).sheetText
        }
        XCTAssertFalse(text(1e308).contains("Saves about"))
        XCTAssertFalse(text(-5).contains("Saves about"))
        XCTAssertFalse(text(.infinity).contains("Saves about"))
        XCTAssertTrue(text(120.4).contains("Saves about 120 tokens"))
    }

    func testSheetTextCarriesTheRequiredCopy() throws {
        let plan = ValidatedPlan(
            tipId: "t", scope: "local", target: file, change: .removeHook(event: "SessionStart", command: "bd prime"),
            fileHash: nil, before: nil, after: nil, saving: 120, warning: "careful", gitignored: false, allowSymlink: false
        )
        let text = plan.sheetText
        XCTAssertTrue(text.contains("SessionStart"))
        XCTAssertTrue(text.contains("bd prime"))
        XCTAssertTrue(text.contains("Saves about 120 tokens"))
        XCTAssertTrue(text.contains("careful"))
        XCTAssertTrue(text.contains("Takes effect in new sessions. If you just approved a permission in this project, check it's still there."))
        XCTAssertTrue(text.contains("This file isn't ignored by git; add it to .gitignore so it isn't committed."))
    }
}

private final class DiscardFailingJournal: ChangeJournal {
    override func discard(id: UUID) throws {
        throw SettingsWriterError.ioFailure(operation: "discard", errno: 0)
    }
}
