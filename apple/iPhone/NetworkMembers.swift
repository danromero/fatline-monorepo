import SwiftUI
import UIKit

/// A network's members, pushed from Members at the top right of Home and Activity: how many, then you
/// first and each member with their picture, who
/// opens their card, where Mute is. Settings › Muted lists whom you've muted. For the admin, Invite People
/// comes first: it makes a one-use link that works for 7 days and opens the share sheet with it. Then the
/// invites that can still let someone in, each to share again or revoke. design/network-invites-plan.md;
/// option D on the canvas's "Members, easier to find" page.
struct NetworkMembersView: View {
    @Environment(NetworkModel.self) private var model
    @Environment(\.openMember) private var openMember
    @State private var error: String?
    @State private var invites: [NetworkAdminInvite] = []
    @State private var making = false
    @State private var sharing: NetworkAdminInvite?
    @State private var revoking: Set<String> = []

    private var isAdmin: Bool { model.selected?.isAdmin == true }

    private var members: [NetworkMember] {
        let own = model.ownFID
        return model.members.filter { $0.fid == own } + model.members.filter { $0.fid != own }
    }

    var body: some View {
        let members = members
        VStack(spacing: 0) {
            ScrollView {
                LazyVStack(spacing: 0) {
                    if !members.isEmpty {
                        Text(verbatim: Self.count(members.count, in: model.selected?.title))
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, FatlineStyle.gutter)
                            .padding(.vertical, FatlineStyle.rowPadding)
                    }
                    CastDivider()
                    if let error {
                        FeedMessage(text: error, color: FatlineStyle.danger)
                        CastDivider()
                    }
                    if isAdmin {
                        Button(action: makeInvite) {
                            SettingsRow(symbol: "person.badge.plus", title: "Invite People", value: making ? "Making a link…" : nil, trailing: nil)
                        }
                        .buttonStyle(.plain)
                        .disabled(making)
                        .accessibilityIdentifier("network-invite-people")
                        CastDivider()
                        if !invites.isEmpty {
                            SectionLabel(text: "Invited")
                            CastDivider()
                            ForEach(invites) { invite in
                                inviteRow(invite)
                                TextColumnDivider()
                            }
                            SectionLabel(text: "Members")
                            CastDivider()
                        }
                    }
                    ForEach(members) { member in
                        NetworkMemberRow(member: member)
                        TextColumnDivider()
                    }
                }
            }
            .refreshable {
                await model.refresh()
                await loadInvites()
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle("Members")
        .task(id: isAdmin) { await loadInvites() }
        .sheet(item: $sharing) { invite in
            InviteShareSheet(link: invite.link(host: model.selectedHost ?? "")) { sharing = nil }
        }
    }

    /// A one-use invite for anyone, straight into the share sheet.
    private func makeInvite() {
        making = true
        error = nil
        Task {
            defer { making = false }
            do {
                let invite = try await model.makeInvite()
                invites.insert(invite, at: 0)
                sharing = invite
            } catch {
                Platform.haptic(.problem)
                self.error = error.localizedDescription
            }
        }
    }

    /// An open invite and when it ends; tapping it shares it again, and Revoke ends it. Invites made on
    /// the admin pages can be for someone, and say who.
    private func inviteRow(_ invite: NetworkAdminInvite) -> some View {
        let label = invite.forUsername.map { "@\($0)" } ?? invite.note ?? "Invite"
        return HStack(alignment: .center, spacing: FatlineStyle.itemGap) {
            Button { sharing = invite } label: {
                HStack(alignment: .center, spacing: FatlineStyle.avatarGap) {
                    // A link where pictures sit, so its words start on the members' text column.
                    Image(systemName: "link")
                        .font(FatlineStyle.rowGlyph)
                        .frame(width: FatlineStyle.avatarSize, height: FatlineStyle.avatarSize)
                        .accessibilityHidden(true)
                    inviteWords(label, invite)
                }
                .frame(minHeight: FatlineStyle.buttonHitHeight)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(label), \(Self.detail(invite))")
            .accessibilityHint("Shares the invite again")
            revokeButton(invite, label: label)
        }
        .padding(.horizontal, FatlineStyle.gutter)
        .frame(minHeight: FatlineStyle.listRowHeight)
        .accessibilityIdentifier("network-invite-row")
    }

    /// Who an invite is for, then when it ends, on one baseline.
    private func inviteWords(_ label: String, _ invite: NetworkAdminInvite) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.itemGap) {
            Text(verbatim: label)
                .font(FatlineStyle.bodyStrong)
                .lineLimit(1)
            Text(verbatim: Self.detail(invite))
                .font(FatlineStyle.meta)
                .foregroundStyle(FatlineStyle.secondary)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }

    private func revokeButton(_ invite: NetworkAdminInvite, label: String) -> some View {
        Button { revoke(invite) } label: {
            Text("Revoke")
                .font(FatlineStyle.body)
                .foregroundStyle(FatlineStyle.secondary)
                .frame(minWidth: FatlineStyle.postPillWidth, minHeight: FatlineStyle.buttonHitHeight, alignment: .trailing)
                .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(revoking.contains(invite.code))
        .accessibilityLabel("Revoke the invite for \(label)")
    }

    /// "14 people in Pine Street".
    static func count(_ count: Int, in network: String?) -> String {
        let people = count == 1 ? "1 person" : "\(count) people"
        guard let network, !network.isEmpty else { return people }
        return "\(people) in \(network)"
    }

    /// "Expires Dec 1".
    private static func detail(_ invite: NetworkAdminInvite) -> String {
        invite.expires.map { "Expires \(Date(timeIntervalSince1970: TimeInterval($0)).formatted(.dateTime.month(.abbreviated).day()))" } ?? "No end date"
    }

    private func loadInvites() async {
        guard isAdmin else { return }
        do {
            invites = try await model.openInvites()
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func revoke(_ invite: NetworkAdminInvite) {
        Platform.haptic(.pick)
        revoking.insert(invite.code)
        error = nil
        Task {
            do {
                try await model.revokeInvite(invite.code)
                invites.removeAll { $0.code == invite.code }
            } catch {
                self.error = error.localizedDescription
            }
            revoking.remove(invite.code)
        }
    }
}

/// A member's row: their picture, then their username, name, Admin, and Muted. Tapping it opens their card.
struct NetworkMemberRow: View {
    let member: NetworkMember

    @Environment(NetworkModel.self) private var model
    @Environment(\.openMember) private var openMember

    var body: some View {
        let detail = detail
        let picture = model.selectedHost.flatMap { host in member.avatar.flatMap { FeedCast.networkMediaURL($0, host: host) } }
        Button { openMember?(member.fid) } label: {
            HStack(alignment: .center, spacing: FatlineStyle.avatarGap) {
                CastAvatar(url: picture, handle: member.handle, generated: GeneratedPicture(username: member.username, fid: member.fid))
                    .accessibilityHidden(true)
                HStack(alignment: .firstTextBaseline, spacing: FatlineStyle.itemGap) {
                    Text(verbatim: member.handle)
                        .font(FatlineStyle.bodyStrong)
                        .foregroundStyle(member.muted ? FatlineStyle.secondary : FatlineStyle.ink)
                        .lineLimit(1)
                    if let detail {
                        Text(verbatim: detail)
                            .font(FatlineStyle.meta)
                            .foregroundStyle(FatlineStyle.secondary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
            }
            .padding(.horizontal, FatlineStyle.gutter)
            .padding(.vertical, FatlineStyle.itemGap)
            .frame(minHeight: FatlineStyle.listRowHeight)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityLabel([member.handle, detail].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint("Shows their profile")
    }

    /// You, or their name, then Admin and Muted where they apply.
    private var detail: String? {
        var parts: [String] = []
        if member.fid == model.ownFID { parts.append("You") } else if !member.displayName.isEmpty { parts.append(member.displayName) }
        if member.role == "admin" { parts.append("Admin") }
        if member.muted { parts.append("Muted") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

/// Everyone one of Activity's join rows names, newest first, pushed from the row: "ava, jules, and 2
/// others joined" shows three faces at most, and this is all of them. Rows are the members list's, and
/// open their cards. Members' feedback, November 29, 2026.
struct NetworkJoinedView: View {
    let joins: [NetworkJoin]

    @Environment(NetworkModel.self) private var model

    /// Each as the members list has them, which is newer. Someone it doesn't have, having left since or
    /// joined since it was read, shows as the join came.
    private var members: [NetworkMember] {
        joins.map { join in
            model.members.first { $0.fid == join.fid }
                ?? NetworkMember(fid: join.fid, username: model.handle(for: join.fid, named: join.username), displayName: "", bio: "",
                                 role: "member", joined: join.time, muted: false, avatar: join.avatar)
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                CastDivider()
                ForEach(members) { member in
                    NetworkMemberRow(member: member)
                    TextColumnDivider()
                }
            }
        }
        .foregroundStyle(FatlineStyle.ink)
        .background(FatlineStyle.paper.ignoresSafeArea())
        .networkTitle("Joined")
    }
}

/// The share sheet for an invite: its link and nothing else, so Copy gives just the link. Messages
/// shows it with the network's name and picture.
struct InviteShareSheet: View {
    let link: URL
    let done: () -> Void

    var body: some View {
        ActivityView(items: [link], done: done)
            .presentationDetents([.medium, .large])
            .ignoresSafeArea()
    }
}

/// The system share sheet.
private struct ActivityView: UIViewControllerRepresentable {
    let items: [Any]
    let done: () -> Void

    func makeUIViewController(context: Context) -> UIActivityViewController {
        let controller = UIActivityViewController(activityItems: items, applicationActivities: nil)
        controller.completionWithItemsHandler = { _, _, _, _ in done() }
        return controller
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
