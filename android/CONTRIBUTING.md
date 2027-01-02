# Android review and contribution plan

This client targets network-local passkeys at [a68e9c3](https://github.com/danromero/fatline-monorepo/tree/a68e9c3bace89990f690093a831c28393326b59a). Before proposing changes, compare the latest upstream network and Apple client with that revision. Re-run [the checks](TESTING.md) on the intended base. Keep deployment settings, private testing notes, credentials and build artifacts out of review.

## Proposed review order

1. Review the JVM protocol in `core/` against the network’s shared vectors, signed fields, approved network keys and post-verification rules. Review dependency licenses and the Android build separately. Require a clean SDK build and lint run before merging.
2. Review the generic client with a stock disposable Worker. Verify existing-member browser sign-in, cold-start behavior, custom scheme interception, screen capture policy, Keystore recovery and device revocation. Exercise onboarding on a narrow phone with larger text and TalkBack. Use a second network with mobile web enrollment to check the full join journey.
3. Keep any server support for native Android passkeys in a separate review. The default client uses browser sign-in.
4. Agree on the app identity, ownership of release keys, update channel and support policy with maintainers. Keep this an experimental client until this review and physical-device tests are complete.

## Enrollment and signing

The generic build works across hosts through the system browser. Enrollment requires either a mobile-capable invite page or initial account creation on a computer. The `joined` callback grants no membership. The subsequent browser ceremony uses a new server challenge for the phone’s device key. Killing the app discards pending attempts. Return to a bare host to restart without spending the invite again.

For native enrollment this implementation targets Android 14+ with a configured credential provider, a screen lock, a valid invitation and a build for that exact host. The app declares a web association, and the HTTPS host must publish a matching package and certificate with `delegate_permission/common.get_login_creds`. The server must explicitly trust the origin derived from the installed signing certificate. See [setup](README.md#optional-native-passkeys), [Credential Manager prerequisites](https://developer.android.com/identity/credential-manager/prerequisites), [creation](https://developer.android.com/identity/passkeys/create-passkeys) and [sign-in](https://developer.android.com/identity/passkeys/sign-in-with-passkeys).

Use a dedicated, protected release signing key for distribution. A debug key is for local tests. For Play App Signing, the certificate that signs the installed app determines the origin and Digital Asset Links fingerprint. The upload certificate alone cannot establish the association. For direct distribution, keep the release key available securely for future updates. This implementation allows only one certificate per network. Plan a rotation and fallback through the browser before changing keys. Review [Android signing](https://developer.android.com/studio/publish/app-signing) and [custom link risks](https://developer.android.com/privacy-and-security/risks/unsafe-use-of-deeplinks).

Push delivery is outside this contribution.
