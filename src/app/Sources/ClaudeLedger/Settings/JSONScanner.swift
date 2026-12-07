import Foundation

enum SpliceError: Error, Equatable {
    case invalidJSON
    case typeMismatch
    case noMatch
    case ambiguous
    case duplicateKey
}

struct JSONNode {
    enum Kind { case object, array, string, number, literal }

    struct Member {
        let key: String
        let keyRange: Range<Int>
        let value: JSONNode
    }

    let kind: Kind
    let range: Range<Int>
    var members: [Member] = []
    var elements: [JSONNode] = []
    var string = ""

    func member(_ key: String) -> JSONNode? {
        members.last(where: { $0.key == key })?.value
    }
}

struct JSONScanner {
    private static let maxDepth = 128
    private let bytes: [UInt8]
    private var pos = 0
    private var depth = 0

    private init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    static func parse(_ bytes: [UInt8]) throws -> JSONNode {
        var scanner = JSONScanner(bytes: bytes)
        scanner.skipWhitespace()
        let node = try scanner.value()
        scanner.skipWhitespace()
        guard scanner.pos == bytes.count else { throw SpliceError.invalidJSON }
        return node
    }

    private var peek: UInt8? { pos < bytes.count ? bytes[pos] : nil }

    private mutating func skipWhitespace() {
        while let byte = peek, byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D { pos += 1 }
    }

    private mutating func expect(_ char: Character) throws {
        guard peek == char.asciiValue else { throw SpliceError.invalidJSON }
        pos += 1
    }

    private mutating func value() throws -> JSONNode {
        guard let byte = peek else { throw SpliceError.invalidJSON }
        switch byte {
        case UInt8(ascii: "{"): return try object()
        case UInt8(ascii: "["): return try array()
        case UInt8(ascii: "\""):
            let start = pos
            let decoded = try string()
            return JSONNode(kind: .string, range: start..<pos, string: decoded)
        case UInt8(ascii: "t"): return try literal("true")
        case UInt8(ascii: "f"): return try literal("false")
        case UInt8(ascii: "n"): return try literal("null")
        default: return try number()
        }
    }

    private mutating func enter() throws {
        depth += 1
        guard depth <= Self.maxDepth else { throw SpliceError.invalidJSON }
    }

    private mutating func object() throws -> JSONNode {
        try enter()
        defer { depth -= 1 }
        let start = pos
        pos += 1
        var members: [JSONNode.Member] = []
        skipWhitespace()
        if peek == UInt8(ascii: "}") {
            pos += 1
            return JSONNode(kind: .object, range: start..<pos)
        }
        while true {
            skipWhitespace()
            guard peek == UInt8(ascii: "\"") else { throw SpliceError.invalidJSON }
            let keyStart = pos
            let key = try string()
            let keyRange = keyStart..<pos
            skipWhitespace()
            try expect(":")
            skipWhitespace()
            members.append(JSONNode.Member(key: key, keyRange: keyRange, value: try value()))
            skipWhitespace()
            if peek == UInt8(ascii: ",") {
                pos += 1
                continue
            }
            try expect("}")
            return JSONNode(kind: .object, range: start..<pos, members: members)
        }
    }

    private mutating func array() throws -> JSONNode {
        try enter()
        defer { depth -= 1 }
        let start = pos
        pos += 1
        var elements: [JSONNode] = []
        skipWhitespace()
        if peek == UInt8(ascii: "]") {
            pos += 1
            return JSONNode(kind: .array, range: start..<pos)
        }
        while true {
            skipWhitespace()
            elements.append(try value())
            skipWhitespace()
            if peek == UInt8(ascii: ",") {
                pos += 1
                continue
            }
            try expect("]")
            return JSONNode(kind: .array, range: start..<pos, elements: elements)
        }
    }

    private mutating func literal(_ word: String) throws -> JSONNode {
        let start = pos
        let expected = Array(word.utf8)
        guard bytes.count - pos >= expected.count, Array(bytes[pos..<pos + expected.count]) == expected else {
            throw SpliceError.invalidJSON
        }
        pos += expected.count
        return JSONNode(kind: .literal, range: start..<pos)
    }

    private mutating func digits() -> Int {
        let start = pos
        while let byte = peek, byte >= 0x30, byte <= 0x39 { pos += 1 }
        return pos - start
    }

    private mutating func number() throws -> JSONNode {
        let start = pos
        if peek == UInt8(ascii: "-") { pos += 1 }
        guard let first = peek, first >= 0x30, first <= 0x39 else { throw SpliceError.invalidJSON }
        if first == 0x30 { pos += 1 } else { _ = digits() }
        if peek == UInt8(ascii: ".") {
            pos += 1
            guard digits() > 0 else { throw SpliceError.invalidJSON }
        }
        if peek == UInt8(ascii: "e") || peek == UInt8(ascii: "E") {
            pos += 1
            if peek == UInt8(ascii: "+") || peek == UInt8(ascii: "-") { pos += 1 }
            guard digits() > 0 else { throw SpliceError.invalidJSON }
        }
        return JSONNode(kind: .number, range: start..<pos)
    }

    private mutating func hex4() throws -> UInt32 {
        guard bytes.count - pos >= 4 else { throw SpliceError.invalidJSON }
        var result: UInt32 = 0
        for _ in 0..<4 {
            guard let digit = Character(UnicodeScalar(bytes[pos])).hexDigitValue else { throw SpliceError.invalidJSON }
            result = result * 16 + UInt32(digit)
            pos += 1
        }
        return result
    }

    private mutating func unicodeEscape() throws -> UnicodeScalar {
        let high = try hex4()
        guard (0xD800...0xDBFF).contains(high) else {
            guard let scalar = UnicodeScalar(high) else { throw SpliceError.invalidJSON }
            return scalar
        }
        guard peek == UInt8(ascii: "\\"), pos + 1 < bytes.count, bytes[pos + 1] == UInt8(ascii: "u") else {
            throw SpliceError.invalidJSON
        }
        pos += 2
        let low = try hex4()
        guard (0xDC00...0xDFFF).contains(low),
              let scalar = UnicodeScalar(0x10000 + ((high - 0xD800) << 10) + (low - 0xDC00))
        else { throw SpliceError.invalidJSON }
        return scalar
    }

    private mutating func string() throws -> String {
        pos += 1
        var decoded: [UInt8] = []
        while true {
            guard let byte = peek, byte >= 0x20 else { throw SpliceError.invalidJSON }
            pos += 1
            switch byte {
            case UInt8(ascii: "\""):
                return String(decoding: decoded, as: UTF8.self)
            case UInt8(ascii: "\\"):
                guard let escape = peek else { throw SpliceError.invalidJSON }
                pos += 1
                switch escape {
                case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): decoded.append(escape)
                case UInt8(ascii: "b"): decoded.append(0x08)
                case UInt8(ascii: "f"): decoded.append(0x0C)
                case UInt8(ascii: "n"): decoded.append(0x0A)
                case UInt8(ascii: "r"): decoded.append(0x0D)
                case UInt8(ascii: "t"): decoded.append(0x09)
                case UInt8(ascii: "u"): decoded.append(contentsOf: Array(String(try unicodeEscape()).utf8))
                default: throw SpliceError.invalidJSON
                }
            default:
                decoded.append(byte)
            }
        }
    }
}
