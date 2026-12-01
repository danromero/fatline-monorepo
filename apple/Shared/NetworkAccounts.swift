import CryptoKit
import Foundation

// Accounts a network keeps itself, with no Farcaster account behind them, and passkeys
// (docs/NETWORK.md, Accounts and Passkeys; design/relaunch-plan.md, A3). An account is a username and a
// device key made for that network alone. An invite lets the first device in; a passkey lets in the
// next. From there the device approves a network key and signs in as a Farcaster member's does.

/// What approves this device's network keys on one network: the Farcaster device key, which a custody
/// address approved once for every network (`NetworkDevice`), or a key the network took itself, for an
/// account it keeps or a device a passkey let in, which is that network's alone.
struct NetworkDeviceSigner: Sendable {
    struct CustodyApproval: Equatable, Sendable {
        let issuedAt: Int64
        let signature: String
    }

    let fid: UInt64
    /// The private key, raw.
    let key: Data
    /// The custody address's approval, which goes with every join. Nil for a key the network took itself.
    let custody: CustodyApproval?

    var signingKey: Curve25519.Signing.PrivateKey {
        get throws { try Curve25519.Signing.PrivateKey(rawRepresentation: key) }
    }

    var publicKey: Data {
        get throws { try signingKey.publicKey.rawRepresentation }
    }
}

extension NetworkDevice {
    var signer: NetworkDeviceSigner {
        NetworkDeviceSigner(fid: fid, key: key, custody: .init(issuedAt: issuedAt, signature: signature))
    }
}

extension NetworkMembership {
    /// The key that approves this device's network keys here, when it's this network's own.
    var ownSigner: NetworkDeviceSigner? {
        ownDeviceKey.map { NetworkDeviceSigner(fid: fid, key: $0, custody: nil) }
    }
}

extension NetworkMessages {
    /// What a device signs with the key it just made to open an account (docs/NETWORK.md, Accounts):
    /// it holds the key, and asks for this name, lowercase, on this network.
    static func accountText(host: String, username: String, deviceKey: Data, issued: Int64) -> String {
        ["Fatline account", "network: \(host)", "username: \(username)", "key: \(deviceKey.hex)", "issued: \(issued)"].joined(separator: "\n")
    }

    /// What a device signs with its key when a passkey or a welcome-back link lets it in: it holds the
    /// key, and this is its answer to `request`, the passkey's challenge or the link's code.
    static func deviceText(host: String, deviceKey: Data, request: String) -> String {
        ["Fatline device", "network: \(host)", "key: \(deviceKey.hex)", "request: \(request)"].joined(separator: "\n")
    }
}

/// A network's own usernames (docs/NETWORK.md, A network's own usernames): lowercase `a-z`, `0-9` and
/// `-`, 1 to 20 characters, starting and ending with a letter or digit, and not one of the reserved few.
enum NetworkUsername {
    static let maxLength = 20
    static let reserved: Set<String> = ["admin", "everyone", "fatline", "feedback"]

    /// A typed name as it's kept and compared: trimmed, without a leading @, lowercase.
    static func key(_ typed: String) -> String {
        var name = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.hasPrefix("@") { name.removeFirst() }
        return name.lowercased()
    }

    /// Why `name`, as `key` gives it, can't be a username, in the network's words for it, or nil.
    /// "taken" is only the network's to say.
    static func problem(_ name: String) -> String? {
        if name.isEmpty { return "empty" }
        if name.count > maxLength { return "too-long" }
        let allowed = Set("abcdefghijklmnopqrstuvwxyz0123456789-")
        if !name.allSatisfy(allowed.contains) { return "characters" }
        if name.hasPrefix("-") || name.hasSuffix("-") { return "hyphen" }
        if reserved.contains(name) { return "reserved" }
        return nil
    }

    /// What the username step says under the field, as the mockup words it.
    static func words(for check: NetworkUsernameCheck, network: String) -> String {
        if check.free { return "@\(check.name) is free. Letters, numbers and hyphens, up to 20." }
        switch check.problem {
        case "taken": return "@\(check.name) is taken in \(network)."
        case "too-long": return "A username is at most 20 characters."
        case "characters": return "Letters, numbers and hyphens only."
        case "hyphen": return "Start and end with a letter or a number."
        case "reserved": return "@\(check.name) isn’t available."
        default: return "Letters, numbers and hyphens, up to 20."
        }
    }
}

/// When the passkey prompt shows over a network's Home: the network's info carries `passkeyNudge` (the
/// admin turned it on, and this member has no passkey there), the app hasn't shown it for that value yet,
/// the member's own list, when it's been read, has no passkey, and the app's own sheet serves the host.
/// The day a network plans to leave Farcaster, as the passkey screens say it: "December 6", with the year
/// when it isn't this one. `GET /network` sends a calendar day, "YYYY-MM-DD", with no time or zone, so it's
/// the same day wherever the member is. Nil for none, for one that isn't a day, and for one that has passed:
/// a plan the admin let slip says nothing rather than something untrue.
enum LeavingDay {
    /// `abbreviated` says "Dec 6", for the passkey banner's one line.
    static func words(_ text: String?, abbreviated: Bool = false, now: Date = .now, calendar: Calendar = .current,
                      locale: Locale = .current) -> String? {
        guard let text, text.utf8.count == 10 else { return nil }
        let parts = text.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0].count == 4, parts[1].count == 2, parts[2].count == 2,
              let year = Int(parts[0]), let month = Int(parts[1]), let day = Int(parts[2]) else { return nil }
        let components = DateComponents(year: year, month: month, day: day)
        guard components.isValidDate(in: calendar), let date = calendar.date(from: components),
              date >= calendar.startOfDay(for: now) else { return nil }
        var style = Date.FormatStyle(date: .omitted, time: .omitted, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
            .month(abbreviated ? .abbreviated : .wide).day()
        if calendar.component(.year, from: now) != year { style = style.year() }
        return date.formatted(style)
    }
}

enum PasskeyNudge {
    static func isDue(nudge: Int64?, shown: Int64?, hasPasskey: Bool?, canUseSheet: Bool) -> Bool {
        guard let nudge, canUseSheet, hasPasskey != true else { return false }
        return nudge != shown
    }

    /// What happened on the prompt's screen, for whether it spent the ask.
    struct Outcome: Equatable, Sendable {
        /// Its screen appeared: a kill or a story over Home before then spends nothing.
        var appeared = false
        var saved = false
        /// The passkey sheet failed, not cancelled.
        var failed = false
        var notNow = false
    }

    /// Whether the prompt spent its value: once its screen appeared, unless the member's only outcome
    /// was a failed sheet and Not Now, with no passkey saved, which asks again next launch. A plain Not
    /// Now, a save, or the app going away with the prompt up all spend it.
    static func spends(_ outcome: Outcome) -> Bool {
        guard outcome.appeared else { return false }
        return outcome.saved || !(outcome.failed && outcome.notNow)
    }

    /// Whether the app's own passkey sheet serves `host`: one of fatline.tech's, with no port, which the
    /// entitlements name (`webcredentials:*.fatline.tech`). Any other host needs the system's web sheet.
    static func ownSheetServes(_ host: String) -> Bool {
        let name = host.lowercased()
        return name.hasSuffix(".fatline.tech") && !name.contains(":") && name.count > ".fatline.tech".count
    }
}

/// The banner under a network Home's title that saves a passkey and checks it in one tap, for a member who
/// came with Farcaster to a network that has set the day it leaves (the "Passkey banner for 37 Club" canvas,
/// A, picked November 29). It sits where the feed's problem banner goes and stays until one of the member's
/// passkeys has answered the network, so everyone is ready by the day. No Not Now.
enum PasskeyBanner {
    enum Step: Equatable, Sendable {
        case save, saving, checking, done, check
        /// The save didn't finish, and why.
        case notSaved(String)
        /// The check didn't pass, in the network's words.
        case notChecked(String)
    }

    /// What the banner says at a step: a title, one line under it, and its button, if it has one.
    struct Words: Equatable, Sendable {
        let title: String
        let line: String
        var button: String?
        /// A sheet is up: the button can't be pressed.
        var working = false
        /// The checkmark in place of the key.
        var done = false
    }

    /// What a tap on the button does from a step.
    enum Tap: Equatable, Sendable { case save, check, nothing }

    /// Whether the banner can show on a network's Home: a member who came with Farcaster, to a network that
    /// has said the day it leaves (`leavingDay`, nil once that day has passed), where the app's own passkey
    /// sheet serves. Whether the network takes passkeys is asked of the network as the banner loads.
    static func applies(onFarcaster: Bool, leavingDay: String?, host: String) -> Bool {
        onFarcaster && leavingDay != nil && PasskeyNudge.ownSheetServes(host)
    }

    /// What the banner asks, from the member's passkeys there: save one when there are none, check one when
    /// none has answered the network yet (`used`), and nothing once one has.
    static func step(for passkeys: [NetworkPasskey]) -> Step? {
        if passkeys.contains(where: { $0.used != nil }) { return nil }
        return passkeys.isEmpty ? .save : .check
    }

    /// `day` is "December 6" and `shortDay` "Dec 6" (`LeavingDay`); nil for either says "after the move".
    static func words(_ step: Step, day: String?, shortDay: String?) -> Words {
        switch step {
        case .save: Words(title: "Save a passkey", line: "Required for log ins " + (shortDay.map { "starting \($0)" } ?? "after the move"), button: "Save")
        case .saving: Words(title: "Save a passkey", line: "Waiting for Face ID…", button: "Save", working: true)
        case .checking: Words(title: "Passkey saved", line: "Checking it with Face ID…", working: true)
        case .done: Words(title: "Passkey saved and checked", line: "You’ll sign in with Face ID " + (day.map { "from \($0)" } ?? "after the move"), done: true)
        case .check: Words(title: "Check your passkey", line: "So it works " + (day.map { "on \($0)" } ?? "after the move"), button: "Check")
        case .notSaved(let why): Words(title: "Not saved yet", line: why, button: "Try Again")
        case .notChecked(let why): Words(title: "Not checked yet", line: why, button: "Check")
        }
    }

    static func tap(_ step: Step) -> Tap {
        switch step {
        case .save, .notSaved: .save
        case .check, .notChecked: .check
        case .saving, .checking, .done: .nothing
        }
    }

    /// How long the banner waits after the save sheet before asking for the check's, so iOS has put the
    /// first away.
    static let sheetPause: Duration = .milliseconds(500)

    /// Whether a step is mid-sheet, or showing its result, so a fresh read of the list mustn't replace it.
    static func isBusy(_ step: Step?) -> Bool {
        step == .saving || step == .checking || step == .done
    }
}

/// What `GET /` says a network does. `accounts`: invites open accounts it keeps, and a passkey signs a new
/// device in; it implies `passkeys`. `passkeys` alone: members can make, list and remove passkeys, which
/// sign no one in until the network leaves Farcaster (a sign-in answers 403 `passkey-not-yet`). Neither, from
/// an older network: no passkeys at all.
struct NetworkRootFlags: Decodable, Equatable, Sendable {
    let accounts: Bool
    let passkeys: Bool
    /// When the network left Farcaster, in Unix seconds, or nil (docs/NETWORK.md, Leaving Farcaster).
    var leftFarcaster: Int64?

    init(accounts: Bool, passkeys: Bool, leftFarcaster: Int64? = nil) {
        self.accounts = accounts
        self.passkeys = passkeys
        self.leftFarcaster = leftFarcaster
    }

    init(from decoder: Decoder) throws {
        enum Keys: String, CodingKey { case accounts, passkeys, leftFarcaster }
        let container = try decoder.container(keyedBy: Keys.self)
        accounts = (try? container.decodeIfPresent(Bool.self, forKey: .accounts)) == true
        passkeys = accounts || (try? container.decodeIfPresent(Bool.self, forKey: .passkeys)) == true
        leftFarcaster = (try? container.decodeIfPresent(Int64.self, forKey: .leftFarcaster)).flatMap { $0 > 0 ? $0 : nil }
    }
}

/// `GET /usernames/{name}?ticket=`: the name as it would be kept, and whether it's free or why not.
struct NetworkUsernameCheck: Decodable, Equatable, Sendable {
    let name: String
    let free: Bool
    var problem: String?
}

/// What `POST /accounts`, `POST /passkeys/signin` and `POST /welcome-back` answer: who the device is now.
struct NetworkAccount: Decodable, Equatable, Sendable {
    let fid: UInt64
    let username: String
    let role: String
}

/// `POST /passkeys/options`: what the passkey sheet takes to make one, bytes as base64url.
struct PasskeyMakeOptions: Decodable, Sendable {
    struct Party: Decodable, Sendable { let id: String; let name: String }
    struct User: Decodable, Sendable { let id: String; let name: String; let displayName: String }
    struct Credential: Decodable, Sendable { let type: String; let id: String }

    let challenge: String
    let rp: Party
    let user: User
    var excludeCredentials: [Credential]?
}

/// `POST /passkeys/signin/options`: what the passkey sheet takes to use one. The challenge is for one
/// device key alone. `POST /passkeys/check/options` answers the same, with the member's own passkeys
/// in `allowCredentials`, which the sheet offers and no other.
struct PasskeyUseOptions: Decodable, Sendable {
    struct Credential: Decodable, Equatable, Sendable { let type: String; let id: String }

    let challenge: String
    let rpId: String
    var allowCredentials: [Credential]? = nil
}

/// A check that didn't come out, with how.
struct PasskeyCheckFailure: Error, Equatable {
    let result: PasskeyCheckResult
}

/// What `POST /passkeys/check` answers: the passkey that answered, and when the network saw it.
struct PasskeyChecked: Decodable, Equatable, Sendable {
    let id: String
    let used: Int64
}

/// How a passkey check came out, in the words Settings › Passkeys shows.
enum PasskeyCheckResult: Equatable, Sendable {
    case works
    /// The network didn't take the answer (401 `passkey-refused`).
    case refused
    /// The passkey isn't the member's any more, or the network has none for them (404).
    case gone
    /// A network from before checks (404 on the options).
    case notYet
    /// The network's own words.
    case failed(String)

    func words(network: String) -> String {
        switch self {
        case .works: "It works. \(network) checked it just now."
        case .refused: "\(network) couldn’t check that passkey. Remove it and save a new one."
        case .gone: "That passkey isn’t on \(network) any more."
        case .notYet: "This network can’t check passkeys yet."
        case .failed(let words): words
        }
    }

    /// What a failed step of the check means. The options: 404 is a network from before checks, or one
    /// that says this member has none left. The answer: 404 is a passkey that's gone, and a 401 means
    /// "remove it" only when the network itself says the passkey doesn't check out or was copied. A
    /// check left too long, a session that ended, or a page in front of the network show their own
    /// words, since the passkey may be fine.
    static func from(_ error: any Error, atOptions: Bool, hasPasskeys: Bool) -> PasskeyCheckResult {
        let refusal = error as? NetworkRefusal
        let status: Int?
        let message: String
        switch error {
        case NetworkError.server(let code, let words): (status, message) = (code, words)
        default: (status, message) = (refusal?.status, refusal?.message ?? "")
        }
        switch (status, atOptions) {
        case (404?, true): return !hasPasskeys || message.contains("No passkey") ? .gone : .notYet
        case (401?, false) where refusal?.code == "passkey-refused" && (message.contains("check out") || message.contains("copied")): return .refused
        case (404?, false): return .gone
        default: return .failed(error.localizedDescription)
        }
    }
}

/// What the passkey sheet answered on making one, as `POST /passkeys` takes it.
struct PasskeyMade: Sendable {
    let clientDataJSON: Data
    let attestationObject: Data
}

/// What the passkey sheet answered on using one, as `POST /passkeys/signin` takes it.
struct PasskeyAssertion: Sendable {
    let id: Data
    let clientDataJSON: Data
    let authenticatorData: Data
    let signature: Data
}

/// One of this member's passkeys on a network (`GET /passkeys`).
struct NetworkPasskey: Decodable, Hashable, Identifiable, Sendable {
    let id: String
    var label: String?
    let added: Int64
    var used: Int64?
    var synced: Bool?
}

extension Data {
    /// base64url without padding, as the network takes passkey answers.
    var base64URL: String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

extension NetworkClient {
    /// A client for routes anyone may call, before this device is anyone's.
    static func anyone(_ host: String, transport: @escaping Transport) -> NetworkClient {
        NetworkClient(membership: NetworkMembership(host: host, fid: 0, key: Data(), issued: 0, approval: "", status: .pending),
                      transport: transport)
    }

    /// `GET /`: whether the network keeps accounts of its own. An older network says nothing of it.
    static func keepsAccounts(host: String, transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> Bool {
        try await rootFlags(host: host, transport: transport).accounts
    }

    /// `GET /`: what the network says it does, before anyone signs in. An older network says neither.
    static func rootFlags(host: String, transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkRootFlags {
        try await anyone(host, transport: transport).call("GET", "", signedIn: false)
    }

    /// `GET /usernames/{name}?ticket=`. A name that breaks the rule is answered here, without asking.
    static func checkUsername(_ typed: String, host: String, ticket: String,
                              transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkUsernameCheck {
        let name = NetworkUsername.key(typed)
        if let problem = NetworkUsername.problem(name) { return NetworkUsernameCheck(name: name, free: false, problem: problem) }
        let check: NetworkUsernameCheck = try await anyone(host, transport: transport)
            .call("GET", "usernames/\(name)", query: [URLQueryItem(name: "ticket", value: ticket)], signedIn: false)
        // The network's answer is about the name asked.
        guard check.name == name else { throw unreadable }
        return check
    }

    /// `POST /accounts`: opens an account with an invite and a username, for the device key `signer`
    /// holds, which it signs for. Asking again with the same key after a lost answer gets the same account.
    static func openAccount(host: String, invite: String, username: String, deviceKey: Curve25519.Signing.PrivateKey,
                            now: Date = .now, transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkAccount {
        let name = NetworkUsername.key(username)
        let issued = Int64(now.timeIntervalSince1970)
        let publicKey = deviceKey.publicKey.rawRepresentation
        let text = NetworkMessages.accountText(host: host, username: name, deviceKey: publicKey, issued: issued)
        let body: [String: Any] = [
            "invite": invite, "username": name, "deviceKey": publicKey.hex, "issued": issued,
            "signature": try deviceKey.signature(for: Data(text.utf8)).hex,
        ]
        return try await anyone(host, transport: transport).accountAnswer("accounts", body)
    }

    /// `POST /passkeys/signin/options`: what the passkey sheet takes, for the device key that wants in.
    static func passkeySignInOptions(host: String, deviceKey: Data,
                                     transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> PasskeyUseOptions {
        let options: PasskeyUseOptions = try await anyone(host, transport: transport)
            .call("POST", "passkeys/signin/options", json: ["deviceKey": deviceKey.hex], signedIn: false)
        // A passkey belongs to the network's host: one for any other would sign in somewhere else.
        guard options.rpId == host, Data(base64URL: options.challenge, maxCharacters: 512) != nil else { throw unreadable }
        return options
    }

    /// `POST /passkeys/signin`: the passkey's answer, and the new device key's own signature over the
    /// challenge, so nobody is handed a key they don't hold. Answers whose device it is now.
    static func passkeySignIn(host: String, challenge: String, assertion: PasskeyAssertion, deviceKey: Curve25519.Signing.PrivateKey,
                              transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkAccount {
        let publicKey = deviceKey.publicKey.rawRepresentation
        let text = NetworkMessages.deviceText(host: host, deviceKey: publicKey, request: challenge)
        let body: [String: Any] = [
            "id": assertion.id.base64URL, "clientDataJSON": assertion.clientDataJSON.base64URL,
            "authenticatorData": assertion.authenticatorData.base64URL, "signature": assertion.signature.base64URL,
            "deviceKey": publicKey.hex, "deviceSignature": try deviceKey.signature(for: Data(text.utf8)).hex,
        ]
        return try await anyone(host, transport: transport).accountAnswer("passkeys/signin", body)
    }

    /// `POST /welcome-back`: a link the admin made lets this device key in as that member.
    static func openWelcomeBack(host: String, code: String, deviceKey: Curve25519.Signing.PrivateKey,
                                transport: @escaping Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkAccount {
        let publicKey = deviceKey.publicKey.rawRepresentation
        let text = NetworkMessages.deviceText(host: host, deviceKey: publicKey, request: code)
        let body: [String: Any] = ["code": code, "deviceKey": publicKey.hex, "deviceSignature": try deviceKey.signature(for: Data(text.utf8)).hex]
        return try await anyone(host, transport: transport).accountAnswer("welcome-back", body)
    }

    /// An answer naming who the device is. What the network turns down is thrown as a `NetworkRefusal`,
    /// in its own words and code, a `401` included: here it means a signature or clock that's off, not a
    /// session that ended. Not reaching it is `NetworkError.unreachable`, as everywhere.
    private func accountAnswer(_ path: String, _ body: [String: Any]) async throws -> NetworkAccount {
        let (data, response) = try await send("POST", path, json: body, token: nil)
        guard (200..<300).contains(response.statusCode) else { throw NetworkRefusal(status: response.statusCode, data: data) }
        guard let account = try? JSONDecoder().decode(NetworkAccount.self, from: data), account.fid > 0,
              NetworkLimits.fits(account.username, NetworkLimits.usernameBytes) else { throw Self.unreadable }
        return account
    }

    // MARK: Passkeys, signed in

    /// `POST /passkeys/options`: what the passkey sheet takes to make one for this member.
    func passkeyOptions() async throws -> PasskeyMakeOptions {
        let options: PasskeyMakeOptions = try await call("POST", "passkeys/options")
        guard options.rp.id == membership.host, Data(base64URL: options.challenge, maxCharacters: 512) != nil,
              Data(base64URL: options.user.id, maxCharacters: 512) != nil else { throw told(Self.unreadable, "POST", "passkeys/options") }
        return options
    }

    /// `POST /passkeys`: keeps the passkey the sheet just made, with what made it ("iPhone"), so the
    /// list can tell one from another.
    func addPasskey(_ made: PasskeyMade, label: String? = nil) async throws -> NetworkPasskey {
        var body = ["clientDataJSON": made.clientDataJSON.base64URL, "attestationObject": made.attestationObject.base64URL]
        if let label { body["label"] = label }
        return try await call("POST", "passkeys", json: body)
    }

    /// `GET /passkeys`: this member's own.
    func passkeys() async throws -> [NetworkPasskey] {
        struct List: Decodable { let passkeys: [NetworkPasskey] }
        let list: List = try await call("GET", "passkeys")
        return list.passkeys.prefix(10).filter { NetworkLimits.fits($0.id, NetworkLimits.hashBytes * 4) && NetworkLimits.fits($0.label, 256) }
    }

    /// `POST /passkeys/check/options`: what the sheet takes to check one of this member's passkeys.
    /// What the network turns down comes back as a `NetworkRefusal` and isn't reported to its admin: a
    /// 404 here is a network from before checks, or a member with none left, not an error of the app's.
    func passkeyCheckOptions() async throws -> PasskeyUseOptions {
        if membership.token == nil { throw NetworkError.notSignedIn }
        let (data, response) = try await send("POST", "passkeys/check/options", token: membership.token)
        guard (200..<300).contains(response.statusCode) else { throw NetworkRefusal(status: response.statusCode, data: data) }
        guard let options = try? JSONDecoder().decode(PasskeyUseOptions.self, from: data),
              options.rpId == membership.host, Data(base64URL: options.challenge, maxCharacters: 512) != nil else {
            throw told(Self.unreadable, "POST", "passkeys/check/options")
        }
        return options
    }

    /// `POST /passkeys/check`: the sheet's answer, which the network verifies and keeps no device for.
    /// What it turns down comes back as a `NetworkRefusal`, a 401 included, which here means the passkey
    /// didn't check out, not a session that ended.
    func checkPasskey(_ assertion: PasskeyAssertion) async throws -> PasskeyChecked {
        if membership.token == nil { throw NetworkError.notSignedIn }
        let body = ["id": assertion.id.base64URL, "clientDataJSON": assertion.clientDataJSON.base64URL,
                    "authenticatorData": assertion.authenticatorData.base64URL, "signature": assertion.signature.base64URL]
        let (data, response) = try await send("POST", "passkeys/check", json: body, token: membership.token)
        guard (200..<300).contains(response.statusCode) else { throw NetworkRefusal(status: response.statusCode, data: data) }
        guard let checked = try? JSONDecoder().decode(PasskeyChecked.self, from: data) else { throw Self.unreadable }
        return checked
    }

    /// `DELETE /passkeys/{id}`. Devices it let in stay signed in.
    func removePasskey(_ id: String) async throws {
        guard Data(base64URL: id, maxCharacters: 1024) != nil else { throw Self.unreadable }
        try await expectNoContent("DELETE", "passkeys/\(id)")
    }
}

/// What a network answered, turning down a request that lets a device in: its status, code and words.
struct NetworkRefusal: LocalizedError, Equatable, Sendable {
    let status: Int
    let code: String?
    let message: String

    var errorDescription: String? { message }

    init(status: Int, code: String?, message: String) {
        self.status = status
        self.code = code
        self.message = message
    }

    /// From an answer's body: its code and message, when it's the network's JSON. A page in front of the
    /// network has neither.
    init(status: Int, data: Data) {
        struct Problem: Decodable { let message: String?; let code: String?; let status: String? }
        let problem = try? JSONDecoder().decode(Problem.self, from: data)
        self.status = status
        // Apps from before codes read `{ "status": "refused" }`, which still means refused.
        code = problem?.code ?? (problem?.status == "refused" ? "refused" : nil)
        message = problem?.message ?? "The network answered \(status)."
    }

    /// The network turned this account away (docs/NETWORK.md, Errors).
    var isRefused: Bool { code == "refused" }

    /// Past one of the network's limits for the day, as `NetworkError.dailyLimit` is for a read.
    var isDailyLimit: Bool { status == 429 && code == "daily-limit" }

    /// Whether the admin's error inbox should hear of it, as `NetworkErrorReports` filters a read's
    /// errors: not a sign-in that ended (401, a clock that's off included), a refusal, or "update Fatline" (426).
    var isReportable: Bool { status != 401 && status != 426 && !isRefused }

    /// The network says this device can't sign in as that account any more: signed out, or unknown here.
    /// The words are the network's (network/src/server/join.ts), matched as the web app matches them.
    var deviceGone: Bool { code == "signed-out" && Self.says(message, ["isn’t signed in to that account", "doesn’t know that device"]) }

    /// The network doesn't know this network key, or it was used up: a new one, joined again, gets past it.
    var networkKeyUnknown: Bool { code == "signed-out" && Self.says(message, ["new network key", "know that key"]) }

    private static func says(_ message: String, _ phrases: [String]) -> Bool {
        let plain = message.replacingOccurrences(of: "’", with: "'")
        return phrases.contains { plain.contains($0.replacingOccurrences(of: "’", with: "'")) }
    }
}

// MARK: Entries that survive a failure

/// One way in under way on a network, kept in this device's Keychain from before anything is spent until
/// the membership is saved, so a lost answer, a failed join or a killed app resumes rather than spending
/// an invite, a passkey's Face ID, a device row or a link again (design/relaunch-plan.md, A3).
struct NetworkPendingEntry: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        /// `POST /accounts` with an invite and a username. Saved before it goes out.
        case account
        /// A passkey let this device in. Saved once the network answered.
        case passkey
        /// A welcome-back link let this device in. Saved once the network answered.
        case welcomeBack
    }

    /// What a kept entry does when the app opens: carries on, asks first, or goes.
    enum OnLaunch: Equatable { case run, ask, drop }

    /// One begun longer ago than this asks before it carries on (network/web/src/lib/entry.ts).
    static let onItsOwn: TimeInterval = 15 * 60
    /// A sign-in kept longer than this goes unasked, so nobody at this phone can finish it later.
    static let signInKept: TimeInterval = 24 * 60 * 60
    static let startOverWarning = "Your account may already be open. Starting over leaves it without a way in."
    static let linkSpentWarning = "Your welcome-back link is already used. Starting over means asking for a new one."

    let host: String
    let kind: Kind
    /// The device key for this network alone, raw. The same on every try.
    let deviceKey: Data
    /// For an account: the invite and the name asked for, resent as they were.
    var invite: String?
    var username: String
    /// Who the device is, once the network said.
    var fid: UInt64?
    var role: String?
    /// When it was begun. Nil from a build before it, which counts as long ago.
    var started: Date?
    /// `POST /accounts` has gone out at least once, so an account may be open with no answer.
    var asked: Bool?

    var account: NetworkAccount? { fid.map { NetworkAccount(fid: $0, username: username, role: role ?? "member") } }

    /// Whether this entry carries on by itself when the app opens. A sign-in always asks, since someone
    /// else may have left it. A passkey's goes after a day, which costs only another Face ID. An account
    /// asks after 15 minutes and never goes, since its key may be its only way in; nor does a welcome-back
    /// link's, whose key is all the spent link bought.
    func onLaunch(now: Date = .now) -> OnLaunch {
        let age = started.map { now.timeIntervalSince($0) } ?? .infinity
        switch kind {
        case .passkey: return age > Self.signInKept ? .drop : .ask
        case .welcomeBack: return .ask
        case .account: return age > Self.onItsOwn ? .ask : .run
        }
    }

    /// "Finish opening @ada?" or "Finish signing in as @ada?".
    var finishQuestion: String {
        kind == .account ? "Finish opening @\(username)?" : "Finish signing in as @\(username)?"
    }

    /// Whether starting over might leave an open account with no way in, so Start Over asks first.
    var mayHaveAccount: Bool { kind == .account && (asked == true || fid != nil) }

    /// What Start Over asks first, when dropping this entry loses something: an account that may be open,
    /// or the key a spent welcome-back link let in. Nil for a passkey's, which another Face ID replaces.
    var startOverQuestion: String? {
        switch kind {
        case .account: mayHaveAccount ? Self.startOverWarning : nil
        case .welcomeBack: Self.linkSpentWarning
        case .passkey: nil
        }
    }
}

/// Where pending entries are kept: one per host, in memory for this launch and written through to the
/// Keychain. A write that fails leaves the entry in memory and says so, so the flow stops with the key
/// still held rather than going on with nothing kept.
final class NetworkPendingStore: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [NetworkPendingEntry]
    private let write: @Sendable ([NetworkPendingEntry]) throws -> Void

    init(read: () -> [NetworkPendingEntry], write: @escaping @Sendable ([NetworkPendingEntry]) throws -> Void) {
        entries = read()
        self.write = write
    }

    static let keychainValue = KeychainValue<[NetworkPendingEntry]>(account: "network-pending-v1")

    /// The app's own Keychain, as memberships are kept: this device only, never synced, and not in the
    /// notification extension's group.
    static func keychain() -> NetworkPendingStore {
        NetworkPendingStore(read: { (try? keychainValue.load()) ?? [] }) { entries in
            if entries.isEmpty { try keychainValue.remove() } else { try keychainValue.save(entries) }
        }
    }

    /// For tests: nothing written, or every write failing.
    static func inMemory(failingWrites: Bool = false) -> NetworkPendingStore {
        NetworkPendingStore(read: { [] }) { _ in if failingWrites { throw NetworkEntryError.notKept } }
    }

    func load() -> [NetworkPendingEntry] { lock.withLock { entries } }

    func entry(for host: String) -> NetworkPendingEntry? { load().first { $0.host == host } }

    /// Keeps `entry` in place of any for its host. Throws when the Keychain wouldn't take it; it's kept in
    /// memory all the same.
    func put(_ entry: NetworkPendingEntry) throws {
        let next = lock.withLock { () -> [NetworkPendingEntry] in
            entries = entries.filter { $0.host != entry.host } + [entry]
            return entries
        }
        try write(next)
    }

    /// Forgets `host`'s entry. A Keychain that won't take it leaves a stale entry there, which the next
    /// launch drops once it finds its membership saved.
    func clear(_ host: String) {
        let next = lock.withLock { () -> [NetworkPendingEntry]? in
            guard entries.contains(where: { $0.host == host }) else { return nil }
            entries = entries.filter { $0.host != host }
            return entries
        }
        if let next { try? write(next) }
    }
}

/// Why a way in stopped.
enum NetworkEntryError: LocalizedError, Equatable {
    /// The network said no in a way that means nothing was spent, or the device isn't the account's
    /// any more. The pending entry is gone; the form comes back with the network's reason.
    case refused(String)
    /// The outcome isn't known: no answer, a server error, too many requests, a clock that's off. The entry
    /// is kept, and Try Again resends the same thing.
    case unfinished(String, rateLimited: Bool)
    /// Another way in is kept for `host`: it finishes, or starts over, first.
    case kept(String)
    /// This iPhone's Keychain wouldn't keep the device key. It's held while the app stays open.
    case notKept

    var errorDescription: String? {
        switch self {
        case .refused(let words), .unfinished(let words, _): words
        case .kept: "Finish the sign-in under way first, or start it over."
        case .notKept: "This iPhone couldn’t save your key. Keep Fatline open and try again."
        }
    }

    static let rateLimitedWords = "Lots of sign-ins from this address. Trying again in a moment."
}

/// The ways into a network that keeps accounts, each resumable from its pending entry: opening an
/// account, a passkey, a welcome-back link. Each ends with this device joined and signed in, as a
/// membership the caller saves, then clears the entry with `finished`. Only the network's own answers,
/// by their codes, end an entry; anything else keeps it to try again (network/web/src/lib/entry.ts).
struct NetworkEntryFlow: Sendable {
    let store: NetworkPendingStore
    var transport: NetworkClient.Transport = { try await HTTP.loadResponse($0) }
    var now: @Sendable () -> Date = { .now }
    #if DEBUG
    /// `-FatlineStopBeforeJoin YES`: the app quits once the network has said who this device is (an
    /// account opened, a passkey or link used) and the entry is kept, before the join, so a walk can check
    /// what reopening does.
    var stopBeforeJoin = UserDefaults.standard.bool(forKey: "FatlineStopBeforeJoin")
    #endif

    /// A device joined and signed in, with who it is.
    struct Joined: Sendable {
        let membership: NetworkMembership
        let account: NetworkAccount
        let kind: NetworkPendingEntry.Kind
    }

    /// Opens an account, or with an account entry already kept for `host`, finishes that one with its own
    /// key, invite and name, whatever was typed since. Another kind kept there finishes first.
    func openAccount(host: String, invite: String, username: String) async throws -> Joined {
        if let kept = store.entry(for: host) {
            guard kept.kind == .account else { throw NetworkEntryError.kept(host) }
            return try await resume(kept)
        }
        let entry = NetworkPendingEntry(host: host, kind: .account, deviceKey: Curve25519.Signing.PrivateKey().rawRepresentation,
                                        invite: invite, username: NetworkUsername.key(username), started: now())
        // Kept before the request goes out: its answer may be lost after the network spent the invite.
        do { try store.put(entry) } catch {
            store.clear(host)
            throw NetworkEntryError.notKept
        }
        return try await resume(entry)
    }

    /// Signs in with a passkey: the sheet once, then the entry is kept from the network's answer on. A
    /// passkey sign-in kept here resumes; any other way in kept here finishes first.
    func signInWithPasskey(host: String, assert: @Sendable (PasskeyUseOptions) async throws -> PasskeyAssertion) async throws -> Joined {
        if let kept = store.entry(for: host) {
            guard kept.kind == .passkey, kept.fid != nil else { throw NetworkEntryError.kept(host) }
            return try await resume(kept)
        }
        let key = Curve25519.Signing.PrivateKey()
        let account: NetworkAccount
        do {
            let options = try await NetworkClient.passkeySignInOptions(host: host, deviceKey: key.publicKey.rawRepresentation, transport: transport)
            let assertion = try await assert(options)
            account = try await NetworkClient.passkeySignIn(host: host, challenge: options.challenge, assertion: assertion,
                                                            deviceKey: key, transport: transport)
        } catch let refusal as NetworkRefusal {
            throw signInRefusal(refusal)
        }
        return try await keepAndResume(host: host, kind: .passkey, key: key, account: account)
    }

    /// Signs in with a welcome-back link. A lost answer to the link itself still spends it: the network
    /// spends it and nothing tells this device who it is. Any way in kept here finishes first, never
    /// silently in its place.
    func openWelcomeBack(host: String, code: String) async throws -> Joined {
        if store.entry(for: host) != nil { throw NetworkEntryError.kept(host) }
        let key = Curve25519.Signing.PrivateKey()
        let account: NetworkAccount
        do {
            account = try await NetworkClient.openWelcomeBack(host: host, code: code, deviceKey: key, transport: transport)
        } catch let refusal as NetworkRefusal {
            throw signInRefusal(refusal)
        }
        return try await keepAndResume(host: host, kind: .welcomeBack, key: key, account: account)
    }

    /// Takes up `host`'s kept entry where it stopped.
    func resume(host: String) async throws -> Joined {
        guard let entry = store.entry(for: host) else { throw NetworkEntryError.refused("Start again from your invite.") }
        return try await resume(entry)
    }

    /// The membership is saved, or the person started over: nothing left to resume.
    func finished(_ host: String) { store.clear(host) }

    private func signInRefusal(_ refusal: NetworkRefusal) -> NetworkEntryError {
        refusal.status == 429 ? .unfinished(NetworkEntryError.rateLimitedWords, rateLimited: true) : .refused(refusal.message)
    }

    /// The network answered who this device is: kept at once, before the join.
    private func keepAndResume(host: String, kind: NetworkPendingEntry.Kind, key: Curve25519.Signing.PrivateKey,
                               account: NetworkAccount) async throws -> Joined {
        let entry = NetworkPendingEntry(host: host, kind: kind, deviceKey: key.rawRepresentation, username: account.username,
                                        fid: account.fid, role: account.role, started: now())
        // Held in memory even if the Keychain won't take it, so Try Again in this launch still has the key.
        do { try store.put(entry) } catch { throw NetworkEntryError.notKept }
        return try await resume(entry)
    }

    private func resume(_ start: NetworkPendingEntry) async throws -> Joined {
        var entry = start
        let key = try Curve25519.Signing.PrivateKey(rawRepresentation: entry.deviceKey)
        if entry.fid == nil {
            guard entry.kind == .account, let invite = entry.invite else {
                store.clear(entry.host)
                throw NetworkEntryError.refused("Start again from your invite.")
            }
            if entry.asked != true {
                entry.asked = true
                do { try store.put(entry) } catch { throw NetworkEntryError.notKept }
            }
            let account: NetworkAccount
            do {
                account = try await NetworkClient.openAccount(host: entry.host, invite: invite, username: entry.username,
                                                              deviceKey: key, now: now(), transport: transport)
            } catch {
                throw classifyAccount(error, host: entry.host)
            }
            entry.fid = account.fid
            entry.username = account.username
            entry.role = account.role
            do { try store.put(entry) } catch { throw NetworkEntryError.notKept }
        }
        #if DEBUG
        if stopBeforeJoin { exit(0) }
        #endif
        guard let account = entry.account else { throw NetworkEntryError.refused("Start again from your invite.") }
        let signer = NetworkDeviceSigner(fid: account.fid, key: entry.deviceKey, custody: nil)
        // Each join makes a new network key, so a network that lost the one a join made gets another, once.
        for attempt in 0..<2 {
            var membership: NetworkMembership
            do {
                membership = try await NetworkClient.joinTellingPush(host: entry.host, signer: signer, invite: nil, push: nil,
                                                                     transport: transport).membership
                if membership.status == .approved {
                    membership = try await NetworkClient(membership: membership, transport: transport).signIn()
                }
            } catch let refusal as NetworkRefusal where refusal.networkKeyUnknown && attempt == 0 {
                continue
            } catch {
                throw classifyJoin(error, host: entry.host)
            }
            if membership.status == .refused {
                store.clear(entry.host)
                throw NetworkEntryError.refused("The network refused @\(account.username) on this device.")
            }
            membership.username = account.username
            membership.accounts = true
            return Joined(membership: membership, account: account, kind: entry.kind)
        }
        throw NetworkEntryError.unfinished("The network didn’t take this device’s key. Try again.", rateLimited: false)
    }

    /// `POST /accounts`: only a refusal that means no account exists, or that this key can't be used,
    /// clears the entry. Anything else keeps it for Try Again.
    private func classifyAccount(_ error: any Error, host: String) -> NetworkEntryError {
        guard let refusal = error as? NetworkRefusal else { return unfinished(error) }
        let nothingOpened: Set<String> = ["username-empty", "username-too-long", "username-characters", "username-hyphen",
                                          "username-reserved", "username-taken", "not-found", "invite-used", "invite-expired",
                                          "invite-for-someone-else"]
        if refusal.status == 429 { return .unfinished(NetworkEntryError.rateLimitedWords, rateLimited: true) }
        guard let code = refusal.code else { return .unfinished(Self.noCodeWords, rateLimited: false) }
        if nothingOpened.contains(code) || code == "refused" {
            store.clear(host)
            return .refused(refusal.message)
        }
        if code == "device-known" {
            // A key the network already holds for something else can't reach what it opened; start afresh.
            store.clear(host)
            return .refused("Something went wrong with this iPhone’s key. Join again.")
        }
        return .unfinished(refusal.message, rateLimited: false)
    }

    /// The join and sign-in: only the network's own word that this device is done here, by code, clears
    /// it: `refused`, or `signed-out` saying the device isn't signed in to that account or isn't known.
    /// A clock that's off, a page in front of the network, anything else, keeps the key to try again.
    private func classifyJoin(_ error: any Error, host: String) -> NetworkEntryError {
        if let refusal = error as? NetworkRefusal {
            if refusal.status == 429 { return .unfinished(NetworkEntryError.rateLimitedWords, rateLimited: true) }
            if refusal.isRefused || refusal.deviceGone {
                store.clear(host)
                return .refused(refusal.isRefused ? refusal.message : "This iPhone was signed out of that account. Sign in again.")
            }
            return .unfinished(refusal.code == nil ? Self.noCodeWords : refusal.message, rateLimited: false)
        }
        return unfinished(error)
    }

    static let noCodeWords = "The network didn’t answer as it should. Your key is kept: try again."

    private func unfinished(_ error: any Error) -> NetworkEntryError {
        switch error as? NetworkError {
        case .server(429, _)?: return .unfinished(NetworkEntryError.rateLimitedWords, rateLimited: true)
        case .dailyLimit(let words)?: return .unfinished(words, rateLimited: false)
        case .unreachable?: return .unfinished("Couldn’t reach the network. Your key is kept: try again.", rateLimited: false)
        default: return .unfinished(error.localizedDescription, rateLimited: false)
        }
    }
}

/// Mends a membership whose network key the network no longer knows: a new network key, approved by the
/// membership's device key (its own, or the Farcaster one), joined and signed in. One at a time per
/// host, and once per failure: every read that failed with the old key gets the one mended membership.
actor NetworkKeyRepair {
    static let shared = NetworkKeyRepair()

    private var running: [String: Task<NetworkMembership, any Error>] = [:]
    /// Mended memberships by the network key they replaced, so a read that failed with the old key late
    /// gets the new one rather than mending again.
    private var mended: [String: NetworkMembership] = [:]

    /// Signs in, mending the network key once if the network says it doesn't know it.
    func signIn(_ membership: NetworkMembership, signer: NetworkDeviceSigner?,
                transport: @escaping NetworkClient.Transport = { try await HTTP.loadResponse($0) }) async throws -> NetworkMembership {
        let id = Self.id(membership)
        if let done = mended[id] { return try await NetworkClient(membership: done, transport: transport).signIn() }
        do {
            return try await NetworkClient(membership: membership, transport: transport).signIn()
        } catch let refusal as NetworkRefusal where refusal.networkKeyUnknown && membership.status == .approved {
            guard let signer else { throw refusal }
            return try await repair(membership, signer: signer, transport: transport)
        }
    }

    /// The new key, joined and signed in, with everything else the membership had.
    func repair(_ membership: NetworkMembership, signer: NetworkDeviceSigner,
                transport: @escaping NetworkClient.Transport) async throws -> NetworkMembership {
        let id = Self.id(membership)
        if let done = mended[id] { return done }
        if let task = running[id] { return try await task.value }
        let task = Task { () throws -> NetworkMembership in
            let joined = try await NetworkClient.joinTellingPush(host: membership.host, signer: signer, invite: nil, push: nil,
                                                                 transport: transport).membership
            var fresh = joined
            if joined.status == .approved { fresh = try await NetworkClient(membership: joined, transport: transport).signIn() }
            var kept = membership
            kept.mendKey(from: fresh)
            return kept
        }
        running[id] = task
        defer { running[id] = nil }
        let result = try await task.value
        mended[id] = result
        return result
    }

    private static func id(_ membership: NetworkMembership) -> String { "\(membership.host) \(membership.key.hex)" }
}

extension NetworkMembership {
    /// Takes a new network key and where it stands from `fresh`, keeping the name, picture, choices and
    /// the device key this membership already had.
    mutating func mendKey(from fresh: NetworkMembership) {
        self = NetworkMembership(host: host, fid: fid, key: fresh.key, issued: fresh.issued, approval: fresh.approval,
                                 status: fresh.status, token: fresh.token, expires: fresh.expires, name: name, isAdmin: isAdmin,
                                 icon: icon, wasApproved: wasApproved == true || fresh.wasApproved == true,
                                 pushChoices: pushChoices, screenshots: screenshots, ownDeviceKey: ownDeviceKey, username: username,
                                 accounts: accounts, passkeys: passkeys)
    }
}
