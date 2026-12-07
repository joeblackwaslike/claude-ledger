import Foundation

struct JSONMember: Codable, Equatable {
    let key: String
    let value: JSONValue
}

indirect enum JSONValue: Codable, Equatable {
    case null
    case bool(Bool)
    case number(String)
    case string(String)
    case array([JSONValue])
    case object([JSONMember])

    static func quote(_ text: String) -> String {
        var out = "\""
        for scalar in text.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            default:
                if scalar.value < 0x20 {
                    out += String(format: "\\u%04x", scalar.value)
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        return out + "\""
    }

    func render(indent: String, unit: String) -> String {
        let inner = indent + unit
        switch self {
        case .null: return "null"
        case .bool(let flag): return flag ? "true" : "false"
        case .number(let text): return text
        case .string(let text): return Self.quote(text)
        case .array(let items):
            guard !items.isEmpty else { return "[]" }
            let lines = items.map { inner + $0.render(indent: inner, unit: unit) }
            return "[\n" + lines.joined(separator: ",\n") + "\n" + indent + "]"
        case .object(let members):
            guard !members.isEmpty else { return "{}" }
            let lines = members.map { inner + Self.quote($0.key) + ": " + $0.value.render(indent: inner, unit: unit) }
            return "{\n" + lines.joined(separator: ",\n") + "\n" + indent + "}"
        }
    }
}

enum SettingsChange: Codable, Equatable {
    case set(keyPath: [String], value: JSONValue)
    case append(keyPath: [String], value: String)
    case removeHook(event: String, command: String)
    case restoreHook(event: String, matcher: String?, entry: JSONValue)
    case unset(keyPath: [String])
    case removeEntry(keyPath: [String], value: String)
    case unsetPruning(keyPath: [String], createdFrom: Int)
}

extension SettingsChange {
    var editedPath: [String] {
        switch self {
        case .set(let path, _), .append(let path, _), .unset(let path), .removeEntry(let path, _), .unsetPruning(let path, _):
            return path
        case .removeHook(let event, _), .restoreHook(let event, _, _):
            return ["hooks", event]
        }
    }
}

enum JSONSplice {
    static func apply(_ change: SettingsChange, to text: String) throws -> String {
        let document = try JSONDocument(text: text)
        try document.rejectDuplicateKeys(along: change.editedPath)
        switch change {
        case .set(let path, let value): return try document.set(path, value)
        case .append(let path, let value): return try document.append(path, value)
        case .removeHook(let event, let command): return try document.removeHook(event: event, command: command)
        case .restoreHook(let event, let matcher, let entry): return try document.restoreHook(event: event, matcher: matcher, entry: entry)
        case .unset(let path): return try document.unset(path)
        case .removeEntry(let path, let value): return try document.removeEntry(path, value)
        case .unsetPruning(let path, let createdFrom): return try document.unsetPruning(path, createdFrom: createdFrom)
        }
    }

    static func validate(_ text: String) throws {
        _ = try JSONDocument(text: text)
    }

    static func value(at path: [String], in text: String) throws -> JSONValue? {
        let document = try JSONDocument(text: text)
        guard case .found(let node, _, _) = try document.lookup(path) else { return nil }
        return document.value(of: node)
    }

    static func hookHandler(event: String, command: String, in text: String) throws -> JSONValue? {
        let document = try JSONDocument(text: text)
        do {
            return document.value(of: try document.singleHookMatch(event: event, command: command).handler)
        } catch SpliceError.noMatch {
            return nil
        }
    }

    static func inverse(of change: SettingsChange, in text: String) throws -> SettingsChange? {
        let document = try JSONDocument(text: text)
        switch change {
        case .set(let path, _):
            switch try document.lookup(path) {
            case .found(let node, _, _): return .set(keyPath: path, value: document.value(of: node))
            case .missing(_, let remaining):
                guard remaining.count > 1 else { return .unset(keyPath: path) }
                return .unsetPruning(keyPath: path, createdFrom: path.count - remaining.count)
            }
        case .unset(let path), .unsetPruning(let path, _):
            guard case .found(let node, _, _) = try document.lookup(path) else { return nil }
            return .set(keyPath: path, value: document.value(of: node))
        case .append(let path, let value):
            if let array = try document.array(at: path), array.elements.contains(where: { $0.kind == .string && $0.string == value }) {
                return nil
            }
            return .removeEntry(keyPath: path, value: value)
        case .removeEntry(let path, let value):
            return .append(keyPath: path, value: value)
        case .removeHook(let event, let command):
            let match = try document.singleHookMatch(event: event, command: command)
            return .restoreHook(event: event, matcher: JSONDocument.matcher(of: match.group), entry: document.value(of: match.handler))
        case .restoreHook(let event, _, let entry):
            guard case .object(let members) = entry,
                  case .string(let command)? = members.last(where: { $0.key == "command" })?.value
            else { return nil }
            return .removeHook(event: event, command: command)
        }
    }
}

private enum Lookup {
    case found(node: JSONNode, parent: JSONNode, index: Int)
    case missing(parent: JSONNode, remaining: [String])
}

private struct HookMatch {
    let eventArray: JSONNode
    let groupIndex: Int
    let group: JSONNode
    let handlers: JSONNode
    let handlerIndex: Int
    let handler: JSONNode
}

private struct JSONDocument {
    let bytes: [UInt8]
    let root: JSONNode

    init(text: String) throws {
        let raw = Array(text.utf8)
        let blank = raw.allSatisfy { $0 == 0x20 || $0 == 0x09 || $0 == 0x0A || $0 == 0x0D }
        let source = blank ? Array("{}\n".utf8) : raw
        bytes = source
        root = try JSONScanner.parse(source)
    }

    private func text(_ range: Range<Int>) -> String {
        String(decoding: bytes[range], as: UTF8.self)
    }

    private func replacing(_ range: Range<Int>, with replacement: String) -> String {
        var out = bytes
        out.replaceSubrange(range, with: Array(replacement.utf8))
        return String(decoding: out, as: UTF8.self)
    }

    private func lineIndent(at offset: Int) -> String {
        var start = offset
        while start > 0, bytes[start - 1] != 0x0A { start -= 1 }
        var end = start
        while end < offset, bytes[end] == 0x20 || bytes[end] == 0x09 { end += 1 }
        return text(start..<end)
    }

    private func spansLines(_ range: Range<Int>) -> Bool {
        bytes[range].contains(0x0A)
    }

    private var unit: String {
        if let first = root.members.first, spansLines(root.range.lowerBound..<first.keyRange.lowerBound) {
            let indent = lineIndent(at: first.keyRange.lowerBound)
            if !indent.isEmpty { return indent }
        }
        return "  "
    }

    func value(of node: JSONNode) -> JSONValue {
        switch node.kind {
        case .string: return .string(node.string)
        case .number: return .number(text(node.range))
        case .literal:
            switch text(node.range) {
            case "true": return .bool(true)
            case "false": return .bool(false)
            default: return .null
            }
        case .array: return .array(node.elements.map(value(of:)))
        case .object: return .object(node.members.map { JSONMember(key: $0.key, value: value(of: $0.value)) })
        }
    }

    func lookup(_ path: [String]) throws -> Lookup {
        guard !path.isEmpty else { throw SpliceError.typeMismatch }
        var node = root
        for (position, key) in path.enumerated() {
            guard node.kind == .object else { throw SpliceError.typeMismatch }
            guard let index = node.members.lastIndex(where: { $0.key == key }) else {
                return .missing(parent: node, remaining: Array(path[position...]))
            }
            let child = node.members[index].value
            if position == path.count - 1 { return .found(node: child, parent: node, index: index) }
            node = child
        }
        throw SpliceError.typeMismatch
    }

    func rejectDuplicateKeys(along path: [String]) throws {
        var node = root
        for key in path {
            guard node.kind == .object else { return }
            let names = node.members.map(\.key)
            guard Set(names).count == names.count else { throw SpliceError.duplicateKey }
            guard let child = node.member(key) else { return }
            node = child
        }
    }

    func array(at path: [String]) throws -> JSONNode? {
        switch try lookup(path) {
        case .missing: return nil
        case .found(let node, _, _):
            guard node.kind == .array else { throw SpliceError.typeMismatch }
            return node
        }
    }

    func set(_ path: [String], _ value: JSONValue) throws -> String {
        switch try lookup(path) {
        case .found(let node, _, _):
            return replacing(node.range, with: value.render(indent: lineIndent(at: node.range.lowerBound), unit: unit))
        case .missing(let parent, let remaining):
            let wrapped = remaining.dropFirst().reversed().reduce(value) { inner, key in
                .object([JSONMember(key: key, value: inner)])
            }
            return insertMember(into: parent, key: remaining[0], value: wrapped)
        }
    }

    func unset(_ path: [String]) throws -> String {
        guard case .found(_, let parent, let index) = try lookup(path) else { throw SpliceError.noMatch }
        let ranges = parent.members.map { $0.keyRange.lowerBound..<$0.value.range.upperBound }
        return removeItem(from: parent, ranges: ranges, at: index)
    }

    func unsetPruning(_ path: [String], createdFrom: Int) throws -> String {
        var text = try unset(path)
        for depth in stride(from: path.count - 2, through: createdFrom, by: -1) {
            let document = try JSONDocument(text: text)
            let ancestor = Array(path.prefix(depth + 1))
            guard case .found(let node, _, _) = try document.lookup(ancestor), node.kind == .object, node.members.isEmpty else { break }
            text = try document.unset(ancestor)
        }
        return text
    }

    func append(_ path: [String], _ entry: String) throws -> String {
        guard let array = try array(at: path) else { return try set(path, .array([.string(entry)])) }
        if array.elements.contains(where: { $0.kind == .string && $0.string == entry }) { return text(0..<bytes.count) }
        return appendElement(to: array, .string(entry))
    }

    func removeEntry(_ path: [String], _ entry: String) throws -> String {
        guard let array = try array(at: path) else { throw SpliceError.noMatch }
        let matches = array.elements.indices.filter { array.elements[$0].kind == .string && array.elements[$0].string == entry }
        guard !matches.isEmpty else { throw SpliceError.noMatch }
        guard matches.count == 1 else { throw SpliceError.ambiguous }
        return removeItem(from: array, ranges: array.elements.map(\.range), at: matches[0])
    }

    private func hookEvents(_ event: String) throws -> JSONNode? {
        try array(at: ["hooks", event])
    }

    private func hookMatches(event: String, command: String) throws -> [HookMatch] {
        guard let events = try hookEvents(event) else { return [] }
        var matches: [HookMatch] = []
        for (groupIndex, group) in events.elements.enumerated() where group.kind == .object {
            guard let handlers = group.member("hooks"), handlers.kind == .array else { continue }
            for (handlerIndex, handler) in handlers.elements.enumerated() where handler.kind == .object {
                guard let candidate = handler.member("command"), candidate.kind == .string, candidate.string == command else { continue }
                matches.append(HookMatch(eventArray: events, groupIndex: groupIndex, group: group, handlers: handlers, handlerIndex: handlerIndex, handler: handler))
            }
        }
        return matches
    }

    func singleHookMatch(event: String, command: String) throws -> HookMatch {
        let matches = try hookMatches(event: event, command: command)
        guard !matches.isEmpty else { throw SpliceError.noMatch }
        guard matches.count == 1 else { throw SpliceError.ambiguous }
        return matches[0]
    }

    func removeHook(event: String, command: String) throws -> String {
        let match = try singleHookMatch(event: event, command: command)
        if match.handlers.elements.count == 1 {
            return removeItem(from: match.eventArray, ranges: match.eventArray.elements.map(\.range), at: match.groupIndex)
        }
        return removeItem(from: match.handlers, ranges: match.handlers.elements.map(\.range), at: match.handlerIndex)
    }

    func restoreHook(event: String, matcher: String?, entry: JSONValue) throws -> String {
        guard let events = try hookEvents(event) else {
            return try set(["hooks", event], .array([Self.group(matcher: matcher, entry: entry)]))
        }
        let sameMatcher = events.elements.first { group in
            group.kind == .object && Self.matcher(of: group) == matcher
        }
        guard let group = sameMatcher else {
            return appendElement(to: events, Self.group(matcher: matcher, entry: entry))
        }
        guard let handlers = group.member("hooks") else {
            return insertMember(into: group, key: "hooks", value: .array([entry]))
        }
        guard handlers.kind == .array else { throw SpliceError.typeMismatch }
        return appendElement(to: handlers, entry)
    }

    static func matcher(of group: JSONNode) -> String? {
        guard let node = group.member("matcher"), node.kind == .string else { return nil }
        return node.string
    }

    private static func group(matcher: String?, entry: JSONValue) -> JSONValue {
        var members: [JSONMember] = []
        if let matcher { members.append(JSONMember(key: "matcher", value: .string(matcher))) }
        members.append(JSONMember(key: "hooks", value: .array([entry])))
        return .object(members)
    }

    private func insertMember(into parent: JSONNode, key: String, value: JSONValue) -> String {
        let baseIndent = lineIndent(at: parent.range.lowerBound)
        guard let last = parent.members.last else {
            let inner = baseIndent + unit
            let member = JSONValue.quote(key) + ": " + value.render(indent: inner, unit: unit)
            let contents = (parent.range.lowerBound + 1)..<(parent.range.upperBound - 1)
            return replacing(contents, with: "\n" + inner + member + "\n" + baseIndent)
        }
        let multiLine = spansLines(parent.range.lowerBound..<parent.members[0].keyRange.lowerBound)
        let indent = multiLine ? lineIndent(at: last.keyRange.lowerBound) : baseIndent
        let member = JSONValue.quote(key) + ": " + value.render(indent: indent, unit: unit)
        let separator = multiLine ? ",\n" + indent : ", "
        return replacing(last.value.range.upperBound..<last.value.range.upperBound, with: separator + member)
    }

    private func appendElement(to array: JSONNode, _ value: JSONValue) -> String {
        guard let last = array.elements.last else {
            let baseIndent = lineIndent(at: array.range.lowerBound)
            let inner = baseIndent + unit
            let rendered = value.render(indent: inner, unit: unit)
            return replacing(array.range, with: "[\n" + inner + rendered + "\n" + baseIndent + "]")
        }
        let multiLine = spansLines(array.range.lowerBound..<array.elements[0].range.lowerBound)
        let indent = multiLine ? lineIndent(at: last.range.lowerBound) : lineIndent(at: array.range.lowerBound)
        let separator = multiLine ? ",\n" + indent : ", "
        return replacing(last.range.upperBound..<last.range.upperBound, with: separator + value.render(indent: indent, unit: unit))
    }

    private func removeItem(from container: JSONNode, ranges: [Range<Int>], at index: Int) -> String {
        if ranges.count == 1 {
            return replacing((container.range.lowerBound + 1)..<(container.range.upperBound - 1), with: "")
        }
        if index == ranges.count - 1 {
            return replacing(ranges[index - 1].upperBound..<ranges[index].upperBound, with: "")
        }
        return replacing(ranges[index].lowerBound..<ranges[index + 1].lowerBound, with: "")
    }
}
