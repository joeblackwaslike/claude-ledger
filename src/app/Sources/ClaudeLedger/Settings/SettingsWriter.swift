import CryptoKit
import Foundation

enum SettingsWriterError: Error, Equatable {
    case symlinkRefused
    case hashMismatch
    case invalidJSON
    case noChange
    case noInverse
    case undoRefused(current: JSONValue?, recorded: JSONValue?)
    case danglingSymlink
    case undoUnavailable
    case journalUnavailable
    case ioFailure(operation: String, errno: Int32)
}

@dynamicMemberLookup
struct ApplyResult {
    let entry: JournalEntry
    let journalStale: Bool

    subscript<Value>(dynamicMember keyPath: KeyPath<JournalEntry, Value>) -> Value {
        entry[keyPath: keyPath]
    }
}

struct SettingsWriter {
    enum Stage {
        case resolved
        case beforeRename
    }

    static let backupsPerFile = 20

    private let backupDir: URL
    private let journal: ChangeJournal
    private let fileManager: FileManager
    private let onStage: (Stage) -> Void
    private let log: (String) -> Void

    init(
        backupDir: URL,
        journal: ChangeJournal,
        fileManager: FileManager = .default,
        onStage: @escaping (Stage) -> Void = { _ in },
        log: @escaping (String) -> Void = { logger.error("\($0, privacy: .public)") }
    ) {
        self.backupDir = backupDir
        self.journal = journal
        self.fileManager = fileManager
        self.onStage = onStage
        self.log = log
    }

    var backupFolderName: String { backupDir.lastPathComponent }

    private struct Snapshot {
        let data: Data
        let mode: mode_t
    }

    static func readFile(atPath path: String) throws -> Data? {
        let descriptor = open(path, O_RDONLY)
        guard descriptor >= 0 else {
            let code = errno
            if code == ENOENT { return nil }
            throw SettingsWriterError.ioFailure(operation: "read", errno: code)
        }
        defer { close(descriptor) }
        return try readAll(descriptor)
    }

    private static func readAll(_ descriptor: Int32) throws -> Data {
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 65_536)
        while true {
            let count = read(descriptor, &buffer, buffer.count)
            if count < 0 {
                let code = errno
                if code == EINTR { continue }
                throw SettingsWriterError.ioFailure(operation: "read", errno: code)
            }
            if count == 0 { return data }
            data.append(buffer, count: count)
        }
    }

    private static func writeAll(_ descriptor: Int32, _ data: Data) throws {
        try data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            var offset = 0
            while offset < raw.count {
                let written = write(descriptor, base.advanced(by: offset), raw.count - offset)
                if written < 0 {
                    let code = errno
                    if code == EINTR { continue }
                    throw SettingsWriterError.ioFailure(operation: "write-temp", errno: code)
                }
                offset += written
            }
        }
    }

    private static func openDirectory(_ directory: URL, pinned: Bool) throws -> Int32? {
        let descriptor = open(directory.path, O_RDONLY | O_DIRECTORY | (pinned ? O_NOFOLLOW : 0))
        guard descriptor >= 0 else {
            let code = errno
            if code == ENOENT { return nil }
            if pinned, code == ELOOP || code == ENOTDIR { throw SettingsWriterError.symlinkRefused }
            throw SettingsWriterError.ioFailure(operation: "open-directory", errno: code)
        }
        return descriptor
    }

    private static func readEntry(in directory: Int32, name: String) throws -> Snapshot? {
        let descriptor = openat(directory, name, O_RDONLY | O_NOFOLLOW)
        guard descriptor >= 0 else {
            let code = errno
            if code == ENOENT { return nil }
            if code == ELOOP { throw SettingsWriterError.symlinkRefused }
            throw SettingsWriterError.ioFailure(operation: "read", errno: code)
        }
        defer { close(descriptor) }
        var info = stat()
        guard fstat(descriptor, &info) == 0 else { throw failure("stat") }
        return Snapshot(data: try readAll(descriptor), mode: info.st_mode & 0o7777)
    }

    static func errnoCode(of error: Error) -> Int32 {
        let nsError = error as NSError
        if nsError.domain == NSPOSIXErrorDomain { return Int32(nsError.code) }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? NSError, underlying.domain == NSPOSIXErrorDomain {
            return Int32(underlying.code)
        }
        return 0
    }

    static func failure(_ operation: String) -> SettingsWriterError {
        .ioFailure(operation: operation, errno: errno)
    }

    static func synchronize(_ file: URL) throws {
        let handle = try FileHandle(forUpdating: file)
        defer { try? handle.close() }
        try handle.synchronize()
    }

    static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult
    func apply(_ change: SettingsChange, target: URL, expectedHash: String?, allowSymlink: Bool) throws -> ApplyResult {
        let resolved = try resolve(target, allowSymlink: allowSymlink)
        return try perform(change, at: resolved, expectedHash: expectedHash, allowSymlink: allowSymlink, operation: "apply")
    }

    @discardableResult
    func undo(id: UUID) throws -> ApplyResult {
        guard let entry = journal.entries.first(where: { $0.id == id }), entry.state == .done, let inverse = entry.inverse else {
            throw SettingsWriterError.undoUnavailable
        }
        let file = try resolve(URL(fileURLWithPath: entry.file), allowSymlink: entry.allowSymlink)
        guard let data = try Self.readFile(atPath: file.path) else { throw SettingsWriterError.hashMismatch }
        let decoded = try decode(data)
        try verifyUndoable(entry.change, in: decoded.body)
        let result = try perform(inverse, at: file, expectedHash: Self.sha256Hex(data), allowSymlink: entry.allowSymlink, operation: "undo")
        do {
            try journal.discard(id: entry.id)
        } catch {
            log("settings journal stale after undo")
            return ApplyResult(entry: result.entry, journalStale: true)
        }
        return result
    }

    private func verifyUndoable(_ change: SettingsChange, in text: String) throws {
        switch change {
        case .set(let path, let recorded):
            let current = try JSONSplice.value(at: path, in: text)
            guard current == recorded else { throw SettingsWriterError.undoRefused(current: current, recorded: recorded) }
        case .append(let path, let value):
            let current = try JSONSplice.value(at: path, in: text)
            guard case .array(let items)? = current, items.contains(.string(value)) else {
                throw SettingsWriterError.undoRefused(current: current, recorded: .string(value))
            }
        case .unset(let path):
            let current = try JSONSplice.value(at: path, in: text)
            guard current == nil else { throw SettingsWriterError.undoRefused(current: current, recorded: nil) }
        case .removeHook(let event, let command):
            do {
                _ = try JSONSplice.apply(.removeHook(event: event, command: command), to: text)
                throw SettingsWriterError.undoRefused(current: try JSONSplice.value(at: ["hooks", event], in: text), recorded: nil)
            } catch SpliceError.noMatch {
            }
        case .restoreHook(let event, _, let recorded):
            guard case .object(let members) = recorded,
                  case .string(let command)? = members.last(where: { $0.key == "command" })?.value
            else { throw SettingsWriterError.noInverse }
            let current = try JSONSplice.hookHandler(event: event, command: command, in: text)
            guard current == recorded else { throw SettingsWriterError.undoRefused(current: current, recorded: recorded) }
        case .removeEntry(let path, let value):
            let current = try JSONSplice.value(at: path, in: text)
            if case .array(let items)? = current, items.contains(.string(value)) {
                throw SettingsWriterError.undoRefused(current: current, recorded: nil)
            }
        case .unsetPruning(let path, _):
            let current = try JSONSplice.value(at: path, in: text)
            guard current == nil else { throw SettingsWriterError.undoRefused(current: current, recorded: nil) }
        }
    }

    private func resolve(_ target: URL, allowSymlink: Bool) throws -> URL {
        if allowSymlink {
            let resolved = target.resolvingSymlinksInPath()
            if isSymlink(resolved) { throw SettingsWriterError.danglingSymlink }
            return resolved
        }
        if isSymlink(target) || isSymlink(target.deletingLastPathComponent()) { throw SettingsWriterError.symlinkRefused }
        return target
    }

    private func isSymlink(_ url: URL) -> Bool {
        (try? fileManager.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType) == .typeSymbolicLink
    }

    private struct DecodedText {
        let bom: Bool
        let full: String
        var body: String { bom ? String(full.unicodeScalars.dropFirst()) : full }
    }

    private func decode(_ data: Data) throws -> DecodedText {
        let full = String(decoding: data, as: UTF8.self)
        guard Data(full.utf8) == data else { throw SettingsWriterError.invalidJSON }
        let decoded = DecodedText(bom: data.starts(with: [0xEF, 0xBB, 0xBF]), full: full)
        guard (try? JSONSplice.validate(decoded.body)) != nil else { throw SettingsWriterError.invalidJSON }
        return decoded
    }

    @discardableResult
    private func perform(_ change: SettingsChange, at file: URL, expectedHash: String?, allowSymlink: Bool, operation: String) throws -> ApplyResult {
        onStage(.resolved)
        try journal.requireAvailable()
        let directory = file.deletingLastPathComponent()
        let name = file.lastPathComponent
        var pinned = try Self.openDirectory(directory, pinned: !allowSymlink)
        defer { if let pinned { close(pinned) } }
        let original = try pinned.flatMap { try Self.readEntry(in: $0, name: name) }?.data
        let decoded = try original.map(decode)
        guard original.map(Self.sha256Hex) == expectedHash else { throw SettingsWriterError.hashMismatch }
        let text = decoded?.body ?? ""
        let updated: String
        do {
            updated = try JSONSplice.apply(change, to: text)
        } catch SpliceError.duplicateKey {
            throw SettingsWriterError.invalidJSON
        }
        guard updated != text else { throw SettingsWriterError.noChange }
        guard (try? JSONSplice.validate(updated)) != nil else { throw SettingsWriterError.invalidJSON }
        let inverse = try JSONSplice.inverse(of: change, in: text)
        let written = (decoded?.bom == true ? "\u{FEFF}" : "") + updated

        if let original { try backUp(original, of: file) }
        let entry = JournalEntry(
            id: UUID(), file: file.path, change: change, inverse: inverse, time: Date(),
            state: .pending, before: decoded?.full, after: written, allowSymlink: allowSymlink
        )
        try journal.begin(entry)
        do {
            if pinned == nil {
                try fileManager.createDirectory(at: directory, withIntermediateDirectories: true)
                pinned = try Self.openDirectory(directory, pinned: !allowSymlink)
            }
            guard let descriptor = pinned else { throw SettingsWriterError.ioFailure(operation: "open-directory", errno: ENOENT) }
            try replace(in: descriptor, name: name, with: Data(written.utf8), expectedHash: expectedHash)
        } catch {
            try? journal.discard(id: entry.id)
            throw error
        }
        do {
            try journal.finish(id: entry.id)
        } catch {
            log("settings journal stale after \(operation)")
            return ApplyResult(entry: entry, journalStale: true)
        }
        return ApplyResult(entry: journal.entries.first { $0.id == entry.id } ?? entry, journalStale: false)
    }

    private func replace(in directory: Int32, name: String, with data: Data, expectedHash: String?) throws {
        let tempName = ".\(name).\(UUID().uuidString).tmp"
        let temp = openat(directory, tempName, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
        guard temp >= 0 else { throw Self.failure("create-temp") }
        defer { close(temp) }
        do {
            try Self.writeAll(temp, data)
            guard fsync(temp) == 0 else { throw Self.failure("sync-temp") }
            onStage(.beforeRename)
            let current = try Self.readEntry(in: directory, name: name)
            guard current.map({ Self.sha256Hex($0.data) }) == expectedHash else { throw SettingsWriterError.hashMismatch }
            if let current {
                guard fchmod(temp, current.mode) == 0 else { throw Self.failure("chmod-temp") }
            }
            guard renameat(directory, tempName, directory, name) == 0 else { throw Self.failure("rename") }
        } catch {
            unlinkat(directory, tempName, 0)
            throw error
        }
    }

    private func backUp(_ data: Data, of file: URL) throws {
        try fileManager.createDirectory(at: backupDir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: backupDir.path)
        let prefix = String(Self.sha256Hex(Data(file.path.utf8)).prefix(16)) + "-"
        let stamp = String(format: "%020llu", UInt64(Date().timeIntervalSince1970 * 1_000_000))
        let backup = backupDir.appendingPathComponent(prefix + stamp + "-" + UUID().uuidString.prefix(4) + ".json")
        guard fileManager.createFile(atPath: backup.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw Self.failure("create-backup")
        }
        let mine = try fileManager.contentsOfDirectory(atPath: backupDir.path).filter { $0.hasPrefix(prefix) }.sorted()
        for name in mine.dropLast(Self.backupsPerFile) {
            try? fileManager.removeItem(at: backupDir.appendingPathComponent(name))
        }
    }
}
