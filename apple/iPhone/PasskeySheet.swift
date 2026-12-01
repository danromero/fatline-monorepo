import AuthenticationServices
import UIKit

/// The system's passkey sheet, as the app shows it for a network (docs/NETWORK.md, Passkeys;
/// design/relaunch-plan.md, "The check that settled it"). A passkey belongs to the network's host.
///
/// - The app's own sheet works for hosts under `*.fatline.tech`, which the entitlements name
///   (`webcredentials:*.fatline.tech`) and fatline.tech's association file lists this app for.
/// - Any other host can't use it: iOS asks that host's own association file, which names no app. Those
///   networks need the system's web sheet (`ASWebAuthenticationSession`) on the network's own page,
///   which networks don't serve yet. Until they do, `canUseOwnSheet` is false for them and the screens
///   offer no passkey. THE SEAM: when the page exists, add a `webSheet` path here and use it where
///   `canUseOwnSheet` is false.
@MainActor
final class PasskeySheet: NSObject {
    enum Problem: LocalizedError, Equatable {
        /// The person closed the sheet. Nothing to say.
        case cancelled
        /// This network's host can't use the app's own sheet (see above).
        case otherHost
        case failed(String)

        var errorDescription: String? {
            switch self {
            case .cancelled: nil
            case .otherHost: "Passkeys for this network’s address aren’t in the app yet."
            case .failed(let words): words
            }
        }
    }

    /// Whether the app's own sheet can make and use passkeys for `host`: one of fatline.tech's, with no port.
    static func canUseOwnSheet(_ host: String) -> Bool { PasskeyNudge.ownSheetServes(host) }

    /// Right after install, iOS may not have fetched fatline.tech's association file yet, and the first
    /// try fails (`ASAuthorizationError.failed`, 1004, "Unable to verify webcredentials association").
    /// The sheet tries again this many times, this far apart, before saying anything: only for 1004, and
    /// only when it came back before a sheet could have shown, since a 1004 after the person saw the
    /// sheet (Face ID that failed, say) isn't the association, and showing it again would nag.
    static let retries = 3
    static let retryDelay: Duration = .seconds(3)
    static let associationFailureWithin: TimeInterval = 1.5

    /// What made a passkey, for the network's list: "iPhone" or "iPad".
    static var deviceLabel: String { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone" }

    /// Makes a passkey with what `POST /passkeys/options` said.
    static func make(_ options: PasskeyMakeOptions) async throws -> PasskeyMade {
        guard canUseOwnSheet(options.rp.id), let challenge = Data(base64URL: options.challenge, maxCharacters: 512),
              let user = Data(base64URL: options.user.id, maxCharacters: 512) else { throw Problem.otherHost }
        let authorization = try await perform {
            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rp.id)
            let request = provider.createCredentialRegistrationRequest(challenge: challenge, name: options.user.name, userID: user)
            request.userVerificationPreference = .required
            request.excludedCredentials = (options.excludeCredentials ?? []).compactMap { credential in
                Data(base64URL: credential.id, maxCharacters: 1024).map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
            }
            return request
        }
        guard let made = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialRegistration,
              let attestation = made.rawAttestationObject else { throw Problem.failed("The passkey wasn’t saved. Try again.") }
        return PasskeyMade(clientDataJSON: made.rawClientDataJSON, attestationObject: attestation)
    }

    /// Uses a passkey with what `POST /passkeys/signin/options` said.
    static func use(_ options: PasskeyUseOptions) async throws -> PasskeyAssertion {
        guard canUseOwnSheet(options.rpId), let challenge = Data(base64URL: options.challenge, maxCharacters: 512) else { throw Problem.otherHost }
        let authorization = try await perform {
            let provider = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: options.rpId)
            let request = provider.createCredentialAssertionRequest(challenge: challenge)
            request.userVerificationPreference = .required
            // A check offers only the member's own passkeys there; a sign-in names none.
            request.allowedCredentials = (options.allowCredentials ?? []).compactMap { credential in
                Data(base64URL: credential.id, maxCharacters: 1024).map(ASAuthorizationPlatformPublicKeyCredentialDescriptor.init(credentialID:))
            }
            return request
        }
        guard let used = authorization.credential as? ASAuthorizationPlatformPublicKeyCredentialAssertion,
              let authenticatorData = used.rawAuthenticatorData else { throw Problem.failed("That passkey didn’t answer. Try again.") }
        return PasskeyAssertion(id: used.credentialID, clientDataJSON: used.rawClientDataJSON,
                                authenticatorData: authenticatorData, signature: used.signature)
    }

    /// Shows the sheet for a request made fresh each try, trying again while iOS hasn't the association yet.
    private static func perform(_ request: () -> ASAuthorizationRequest) async throws -> ASAuthorization {
        var attempt = 0
        while true {
            let started = Date.now
            do {
                return try await PasskeySheet().show(request())
            } catch let error as ASAuthorizationError where error.code == .canceled {
                throw Problem.cancelled
            } catch let error as ASAuthorizationError
                        where error.code.rawValue == 1004 && attempt < retries && Date.now.timeIntervalSince(started) < associationFailureWithin {
                attempt += 1
                LaunchLog.record(.info, "Passkey sheet", "Tried again after \(error.code.rawValue)")
                try await Task.sleep(for: retryDelay)
            } catch let error as ASAuthorizationError {
                LaunchLog.record(.failed, "Passkey sheet", "\(error.code.rawValue) \(error.localizedDescription)")
                throw Problem.failed(error.code == .failed
                                     ? "iPhone couldn’t reach the passkey. Try again in a minute."
                                     : "The passkey sheet didn’t finish. Try again.")
            }
        }
    }

    private var continuation: CheckedContinuation<ASAuthorization, any Error>?
    private var controller: ASAuthorizationController?

    private func show(_ request: ASAuthorizationRequest) async throws -> ASAuthorization {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            self.controller = controller
            controller.performRequests()
        }
    }

    private func finish(_ result: Result<ASAuthorization, any Error>) {
        continuation?.resume(with: result)
        continuation = nil
        controller = nil
    }
}

extension PasskeySheet: ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        MainActor.assumeIsolated { finish(.success(authorization)) }
    }

    nonisolated func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
        MainActor.assumeIsolated { finish(.failure(error)) }
    }

    nonisolated func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first ?? ASPresentationAnchor()
        }
    }
}
