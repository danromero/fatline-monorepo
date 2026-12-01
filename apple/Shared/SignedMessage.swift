import CryptoKit
import Foundation

/// A draft split the way the network stores a cast: each mention leaves the text, and is kept as an
/// FID with the byte offset where its name goes back in.
struct CastMentions: Equatable {
    let text: String
    let fids: [UInt64]
    let positions: [UInt32]

    /// The network allows this many in one cast.
    static let limit = 10
    private static let nameCharacters = Set("abcdefghijklmnopqrstuvwxyz0123456789-_.")

    init(draft: String, handles: [String: UInt64]) {
        var text = ""
        var fids: [UInt64] = []
        var positions: [UInt32] = []
        var previous: Character?
        var index = draft.startIndex
        while index < draft.endIndex {
            let character = draft[index]
            // An @ in the middle of a word is an email address or the like, not a mention.
            let startsName = character == "@" && !(previous.map { $0.isLetter || $0.isNumber || $0 == "_" } ?? false)
            guard startsName, fids.count < Self.limit else {
                text.append(character)
                previous = character
                index = draft.index(after: index)
                continue
            }
            var end = draft.index(after: index)
            while end < draft.endIndex, Self.nameCharacters.contains(Character(draft[end].lowercased())) {
                end = draft.index(after: end)
            }
            // "Thanks @dwr." ends with a full stop that isn't part of the name.
            var nameEnd = end
            var found: UInt64?
            while nameEnd > draft.index(after: index) {
                if let fid = handles[draft[draft.index(after: index)..<nameEnd].lowercased()] {
                    found = fid
                    break
                }
                guard ".-_".contains(draft[draft.index(before: nameEnd)]) else { break }
                nameEnd = draft.index(before: nameEnd)
            }
            if let found {
                fids.append(found)
                positions.append(UInt32(text.utf8.count))
                text += draft[nameEnd..<end]
            } else {
                text += draft[index..<end]
            }
            previous = draft[draft.index(before: end)]
            index = end
        }
        self.text = text
        self.fids = fids
        self.positions = positions
    }
}

struct SnapchainMessage {
    let hash: String
    let bytes: Data

    static func timestamp(_ date: Date = .now) throws -> UInt32 {
        let seconds = floor(date.timeIntervalSince1970) - 1_609_459_200
        guard seconds > 0, seconds <= Double(UInt32.max) else { throw PostingError.invalidClock }
        return UInt32(seconds)
    }

    /// `network` is Farcaster mainnet unless given. Fatline networks pass nil, which leaves the field
    /// out so no Farcaster node accepts the message.
    static func sign(type: UInt64, field: UInt64, body: Data, fid: UInt64,
                     key: Curve25519.Signing.PrivateKey, date: Date = .now, network: UInt64? = 1) throws -> Self {
        var messageData = Protobuf()
        messageData.integer(1, type)
        messageData.integer(2, fid)
        messageData.integer(3, UInt64(try timestamp(date)))
        if let network { messageData.integer(4, network) }
        messageData.bytes(field, body)

        var hasher = blake3_hasher()
        blake3_hasher_init(&hasher)
        messageData.data.withUnsafeBytes { blake3_hasher_update(&hasher, $0.baseAddress, $0.count) }
        var hash = [UInt8](repeating: 0, count: 20)
        blake3_hasher_finalize(&hasher, &hash, hash.count)
        let digest = Data(hash)

        var message = Protobuf()
        message.bytes(1, messageData.data)
        message.bytes(2, digest)
        message.integer(3, 1) // BLAKE3
        message.bytes(4, try key.signature(for: digest))
        message.integer(5, 1) // Ed25519
        message.bytes(6, key.publicKey.rawRepresentation)
        message.bytes(7, messageData.data)
        return Self(hash: digest.hex, bytes: message.data)
    }
}

struct Protobuf {
    private(set) var data = Data()

    mutating func integer(_ field: UInt64, _ value: UInt64) {
        varint(field << 3)
        varint(value)
    }

    mutating func bytes(_ field: UInt64, _ value: Data) {
        varint(field << 3 | 2)
        varint(UInt64(value.count))
        data.append(value)
    }

    /// One value in a packed list, which goes inside a `bytes` field.
    mutating func packed(_ value: UInt64) { varint(value) }

    private mutating func varint(_ value: UInt64) {
        var remaining = value
        while remaining >= 128 {
            data.append(UInt8(remaining & 127) | 128)
            remaining >>= 7
        }
        data.append(UInt8(remaining))
    }
}

extension Data {
    var hex: String { "0x" + map { String(format: "%02x", $0) }.joined() }

    /// Reads 0x-prefixed hex, the form hashes and keys take in the network's JSON.
    init?(hex: String) {
        guard hex.hasPrefix("0x"), hex.utf8.count.isMultiple(of: 2) else { return nil }
        let digits = Array(hex.dropFirst(2).utf8)
        self.init()
        for index in stride(from: 0, to: digits.count, by: 2) {
            guard let byte = UInt8(String(decoding: digits[index..<index + 2], as: UTF8.self), radix: 16) else { return nil }
            append(byte)
        }
    }
}

enum PostingError: LocalizedError {
    case invalidCast, missingKey, awaitingSigner, unconfirmed, unavailable
    case invalidPhrase, accountNotFound, invalidClock, expiredAuthorization, inactiveKey, postOnlyKey
    case rejected(String)
    case keychain(OSStatus)

    var errorDescription: String? {
        switch self {
        case .invalidPhrase: "Check the spelling and order of the recovery words."
        case .accountNotFound: "This recovery phrase is valid, but it isn’t linked to a Farcaster account. Check that it’s your Farcaster recovery phrase, not one from another wallet."
        case .invalidClock: "Check your \(Platform.deviceName)’s date and time."
        case .expiredAuthorization: "The authorization expired. Enter your phrase again."
        case .inactiveKey: "This \(Platform.deviceName)’s posting key is no longer active. Sign out and enter your recovery phrase to post again."
        case .postOnlyKey: "This \(Platform.deviceName)’s posting key can only post. Sign out and enter your recovery phrase again to get one that can delete casts."
        case .invalidCast: "Write a cast of up to 320 UTF-8 bytes."
        case .missingKey: "The posting key is unavailable."
        case .awaitingSigner: "Snapchain is still syncing the posting key. Try again."
        case .unconfirmed: "Retry to check the same cast."
        case .unavailable: "Couldn’t reach the service. Try again."
        case .rejected(let reason): reason
        case .keychain: "Fatline couldn’t access the Keychain."
        }
    }
}
