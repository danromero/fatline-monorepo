import Intents
import UserNotifications

/// Opens each network's sealed note and writes its words: the network's name as this iPhone saved it,
/// and what happened, from `PushNote`. The keys are in the Keychain the app shares through its App
/// Group (`PushKeychain`), readable once the phone has been unlocked since it started. If anything
/// fails, the note shows "Something new in a network."
///
/// One person's note then gets their face in place of the app's icon, and the post's first picture,
/// both loaded from the network this iPhone saved. When either doesn't load, or iOS calls time, the
/// note shows without it: initials for the face, the words alone for the picture.
final class NotificationService: UNNotificationServiceExtension {
    private var pending: PendingNote?
    private var loading: Task<Void, Never>?

    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        let content = (request.content.mutableCopy() as? UNMutableNotificationContent) ?? UNMutableNotificationContent()
        let group = PushKeychain.appGroup
        let targets = group.map { PushKeychain.loadAll(group: $0) } ?? []
        let delivery = PushDelivery.make(userInfo: request.content.userInfo, targets: targets)
        content.title = delivery.title
        content.subtitle = delivery.subtitle
        content.body = delivery.body
        // Only what a tap needs, written here from the target, never the sealed note or anything the
        // payload carried besides.
        content.userInfo = delivery.tap?.userInfo ?? [:]
        if let thread = delivery.thread { content.threadIdentifier = thread }
        if delivery.countsOnBadge, let group, let badge = PushBadge(group: group) {
            content.badge = NSNumber(value: badge.add(delivery.thread ?? ""))
        } else {
            content.badge = nil
        }
        let pending = PendingNote(content: content, person: delivery.person, show: contentHandler)
        self.pending = pending
        guard let person = delivery.person else { return pending.show(face: nil) }
        let picture = delivery.picture
        loading = Task {
            async let face = PushMedia.bytes(person.face)
            async let file = PushMedia.file(picture)
            if let file = await file { pending.attach(file) }
            pending.show(face: await face)
        }
    }

    /// iOS is out of patience: the note goes as it stands, with initials if the face isn't in.
    override func serviceExtensionTimeWillExpire() {
        loading?.cancel()
        pending?.show(face: nil)
    }
}

/// The notification being written, and iOS's one chance to show it. iOS calls time on another thread
/// while the downloads run, so every touch takes the lock, and only the first `show` counts.
private final class PendingNote: @unchecked Sendable {
    private let lock = NSLock()
    private let content: UNMutableNotificationContent
    private let person: PushPerson?
    private var handler: ((UNNotificationContent) -> Void)?

    init(content: UNMutableNotificationContent, person: PushPerson?, show: @escaping (UNNotificationContent) -> Void) {
        self.content = content
        self.person = person
        handler = show
    }

    /// The post's picture, which iOS shows small beside the words and whole on a long press.
    func attach(_ file: PushMedia.File) {
        guard let attachment = try? UNNotificationAttachment(identifier: "picture", url: file.url,
                                                             options: [UNNotificationAttachmentOptionsTypeHintKey: file.type.identifier]) else { return }
        lock.withLock { if handler != nil { content.attachments = [attachment] } }
    }

    /// Shows the note, once. One person's is theirs: `face` is their picture, or nil for their initials.
    func show(face: Data?) {
        let handler = lock.withLock {
            defer { self.handler = nil }
            return self.handler
        }
        guard let handler else { return }
        guard let person else { return handler(content) }
        let image = INImage(imageData: face ?? PushFace.standIn(for: person))
        let sender = INPerson(personHandle: INPersonHandle(value: person.id, type: .unknown), nameComponents: nil, displayName: person.name,
                              image: image, contactIdentifier: nil, customIdentifier: person.id)
        // iOS drops a subtitle from one person's message and shows a group's name under the sender's only
        // when the message has another recipient (iOS 27.2, tried each way), so the network is the
        // group and stands in as its other member. The group's picture is the sender's face.
        let network = content.subtitle
        let members = INPerson(personHandle: INPersonHandle(value: person.host, type: .unknown), nameComponents: nil, displayName: network,
                               image: nil, contactIdentifier: nil, customIdentifier: person.host)
        let intent = INSendMessageIntent(recipients: [members], outgoingMessageType: .outgoingMessageText, content: content.body,
                                         speakableGroupName: INSpeakableString(spokenPhrase: network), conversationIdentifier: person.conversation,
                                         serviceName: nil, sender: sender, attachments: nil)
        intent.setImage(image, forParameterNamed: \.speakableGroupName)
        let interaction = INInteraction(intent: intent, response: nil)
        interaction.direction = .incoming
        interaction.donate(completion: nil)
        // Without the capability, as in a fork's build, the words still read right under the app's icon.
        handler((try? content.updating(from: intent)) ?? content)
    }
}
