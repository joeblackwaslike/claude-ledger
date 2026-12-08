import Combine
import Foundation

enum JournalState: String, Codable {
    case pending
    case done
    case needsLook
}

struct JournalEntry: Codable, Equatable, Identifiable {
    var id: UUID
    var file: String
    var change: SettingsChange
    var inverse: SettingsChange?
    var time: Date
    var state: JournalState
    var before: String?
    var after: String?
    var allowSymlink = false
}

typealias PendingEntry = JournalEntry

class ChangeJournal {
    static let maxEntries = 100

    private let url: URL
    private let fileManager: FileManager
    private(set) var entries: [JournalEntry] = []
    private(set) var loadFailure: SettingsWriterError?
    private(set) var recoveredFromCorruption = false
    let changes = PassthroughSubject<Void, Never>()

    init(url: URL, fileManager: FileManager = .default) {
        self.url = url
        self.fileManager = fileManager
        load()
    }

    func requireAvailable() throws {
        if loadFailure != nil { throw SettingsWriterError.journalUnavailable }
    }

    func begin(_ entry: PendingEntry) throws {
        try requireAvailable()
        var pending = entry
        pending.state = .pending
        entries.append(pending)
        do {
            try save()
        } catch {
            entries.removeLast()
            throw error
        }
    }

    func finish(id: UUID) throws {
        try requireAvailable()
        guard let index = entries.firstIndex(where: { $0.id == id }) else { return }
        let snapshot = entries
        compact(index, as: .done)
        do {
            try save()
        } catch {
            entries = snapshot
            throw error
        }
    }

    func discard(id: UUID) throws {
        try requireAvailable()
        let snapshot = entries
        entries.removeAll { $0.id == id }
        do {
            try save()
        } catch {
            entries = snapshot
            throw error
        }
    }

    func clearNeedsLook(id: UUID) throws {
        try requireAvailable()
        guard entries.contains(where: { $0.id == id && $0.state == .needsLook }) else { return }
        try discard(id: id)
    }

    func reconcile() throws -> [JournalEntry] {
        try requireAvailable()
        var flagged: [JournalEntry] = []
        let snapshot = entries
        for entry in entries where entry.state == .pending {
            let current = Self.read(entry.file)
            guard let index = entries.firstIndex(where: { $0.id == entry.id }) else { continue }
            if current == entry.after {
                compact(index, as: .done)
            } else if current == entry.before {
                entries.remove(at: index)
            } else {
                entries[index].state = .needsLook
                flagged.append(entries[index])
            }
        }
        do {
            try save()
        } catch {
            entries = snapshot
            throw error
        }
        return flagged
    }

    private func compact(_ index: Int, as state: JournalState) {
        entries[index].state = state
        entries[index].before = nil
        entries[index].after = nil
        while entries.count > Self.maxEntries, let oldest = entries.firstIndex(where: { $0.state == .done }) {
            entries.remove(at: oldest)
        }
    }

    private static func read(_ path: String) -> String? {
        FileManager.default.contents(atPath: path).map { String(decoding: $0, as: UTF8.self) }
    }

    private func load() {
        let data: Data?
        do {
            data = try SettingsWriter.readFile(atPath: url.path)
        } catch {
            loadFailure = (error as? SettingsWriterError) ?? .ioFailure(operation: "read", errno: 0)
            return
        }
        guard let data else { return }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        if let decoded = try? decoder.decode([JournalEntry].self, from: data) {
            entries = decoded
            return
        }
        let aside = url.appendingPathExtension("corrupt")
        try? fileManager.removeItem(at: aside)
        do {
            try fileManager.moveItem(at: url, to: aside)
            recoveredFromCorruption = true
        } catch {
            loadFailure = .ioFailure(operation: "quarantine-journal", errno: SettingsWriter.errnoCode(of: error))
        }
    }

    private func save() throws {
        let directory = url.deletingLastPathComponent()
        try fileManager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let data = try encoder.encode(entries)
        let temp = directory.appendingPathComponent(".\(url.lastPathComponent).\(UUID().uuidString).tmp")
        guard fileManager.createFile(atPath: temp.path, contents: data, attributes: [.posixPermissions: 0o600]) else {
            throw SettingsWriter.failure("create-journal-temp")
        }
        do {
            try SettingsWriter.synchronize(temp)
            guard rename(temp.path, url.path) == 0 else { throw SettingsWriter.failure("rename-journal") }
        } catch {
            try? fileManager.removeItem(at: temp)
            throw error
        }
        changes.send()
    }
}
