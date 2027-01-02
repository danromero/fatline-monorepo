# Testing the Android client

Use a fresh checkout, Node.js 22.18 or newer, npm, JDK 17 and an Android SDK with API 36 for app tasks. The local backend is the real Worker with disposable Miniflare storage. It uses the upstream in-memory authenticator, a synthetic invitation and generated keys. No deployment, paid services, user accounts, personal data or production credentials are needed.

## Automated checks

Start at the monorepo root.

```sh
cd network
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
WRANGLER_SEND_METRICS=false npm test -- test/webauthn.test.ts test/passkeys.test.ts test/accounts.test.ts test/links.test.ts test/invite-links.test.ts test/web-accounts.test.ts test/web-app.test.ts test/template-network.test.ts
cd ../android
gradle :core:test --rerun-tasks
gradle :app:testDebugUnitTest
gradle :app:assembleDebug :app:assembleOptimized :app:lintDebug
```

`:app:testDebugUnitTest` also needs JDK 21, which Robolectric requires for Android 16. Gradle finds an installed one. It runs the Compose screens and share handling on the JVM with synthetic members, and needs no device or network once its dependencies are downloaded. Set the test JVM’s `shots` system property to a folder to save the rendered screens there.

Use the repository’s npm runner for the link tests. It builds the static assets in the local checkout. Running those tests directly without built assets can return a 404 from the invite page. The application’s JVM protocol tests can run without installing an Android SDK. The Kotlin test process launches `core/fixtures/worker.mts` and communicates with its synthetic authenticator over pipes. The loopback origin is constructed only by the test fixture. The Android manifest disables cleartext.

The fixture exercises `answerForApp` from the web client with a software credential, including its real URL serialization. This does not exercise a browser’s Android intent dispatcher or credential provider.

Browser authentication exercises the stock server with `PQ_REQUIRED=on`. Tests cover registration, second-device admission, sign-in, verified posts, UTF-8 mentions, reply, like, unlike, upload, signed image retrieval, story creation, view and deletion, Lobby, device revocation and sign-out. Negative cases include a replayed response, wrong callback host, changed post text, FID or hash, substituted story status and approval for another network.

`PostingTest` checks polls and votes byte for byte against `network/test/poll-vectors.json`, and follows the Swift cases for mentions, quoted links and conversation layout. `PostingWorkerTest` signs in two synthetic members and exercises votes, voters, quotes, previews and nested replies on the real Worker, then alters poll options, counts, quoted text, the quoted author and the preview picture. `PreviewsTest` reads pages only from a loopback server and checks redirects, size limits and private addresses. The test-only JVM parser uses `org.json`. Runtime JSON comes from the device.

On an **empty disposable emulator** with no other attached devices, run the instrumentation checks. The Android runner manages a test install. Never target someone’s daily phone without permission.

```sh
gradle :app:connectedDebugAndroidTest
```

## Existing validation and limits

The Android 0.1.3 debug build passed an in-place upgrade and four instrumentation checks on an API 36 ARM64 emulator. A separate disposable fixture provided a software passkey and loopback Worker for authenticated UI checks. That local harness is outside this patch. The checked-in JVM tests exercise the Worker and web callback directly. The instrumentation tests cover launcher and intent handling, separate storage for each network, and a share that starts the app.

On a physical Galaxy, browser passkey sign-in, posting a photo, publishing and viewing a photo story, and admin screenshots worked. Browser admin sign-in remains unresolved on that phone. Native Credential Manager enrollment, non-admin capture policy on hardware, TalkBack and release signing still need device validation.

The instrumentation tests run on the debug build. The optimized build leaves out unused code, so check it by hand or with a tool that works from outside the app: open it over the previous version, sign in to another network, post with a photo, vote, and switch networks. Also check it offline and on a network that accepts a request and never answers. Every tab, Back and a switch should work at once.

## Manual acceptance on a test network

1. Start from the launcher at normal and enlarged font scales. Check TalkBack order, light and dark themes, keyboard overlap, back navigation and rotation during a browser handoff.
2. Open `fatline://join?network=friends.example&invite=synthetic-code` as an explicit test intent. Confirm that the address is visible and no connection occurs before tapping **Check network**. Back out without submitting it. Reject a plaintext address or an unsolicited sign-in callback.
3. With an isolated HTTPS network, create an account using its computer web app. Use the same passkey from Android through **Sign in with browser**. Cancel once, repeat, complete and force-stop the app. Relaunch and verify that the encrypted account reopens. Revoke this device from a second session while the app is stopped. Check that returning clears private content when the server refuses access. Try offline forgetting separately and check that the server still lists that device until revoked.
   On a mobile-enabled join page, also test **Join in browser → Back to Fatline → Sign in with browser**. Check that the first return discards the spent invite and grants no access. Test a cold start with just the host after enrollment and try a spent invite with **Already joined? Sign in instead**.
4. For associated builds, test native registration and sign-in with the approved certificate and a different certificate. Confirm user verification is required. Avoid associating production servers with test keys.
5. Send a post with an emoji before a mention. Check the web client’s rendering, then reply from the other client. Like, unlike, view Activity, open a thread and delete a test post. Compare day boundaries and timestamps. Disable stories or media and check that the corresponding controls disappear after refresh.
   Share text, an HTTPS link and a photo from other apps, with Fatline closed, open, signed out and holding a draft. Rotate the phone while writing. Turn off the connection, try to post, then turn it on and try again: there should be one post. Post a poll and a quote, vote from both clients, and compare nested replies with the iPhone app. Check replies with TalkBack and large text.
6. Select two test photos, one with synthetic GPS metadata and one rotated. Check the previews and inspect downloaded originals for orientation and metadata removal. Cancel the picker and deny access. Confirm only selected files are readable.
7. Publish a story, open it from a second account, like and reply. Verify expiration. Send a Lobby message and check that it expires. Revoke the second session, sign out online and confirm that a fresh launch returns to the initial address prompt.
8. Disconnect during media upload and during a send. Verify that refresh makes the outcome clear before retrying and that only an explicit action discards the saved account.

## Account and community regression cases

1. On two disposable networks, use matching local member numbers and different names. Save a photo post in the old build. Upgrade without uninstalling. Check that the original account and saved post open without a passkey prompt.
2. Add the second host. Switch away during the browser challenge. Reject a wrong host and a stale reply, then complete a fresh challenge. Check the composer host and verify posts, drafts, saved references and photos stay with their own network. Revoke one membership from a second device. Forget it and cold-launch the survivor.
3. Edit the name and bio on one network. Change the picture separately and cancel an edit. Check that only that network changed. Test each field’s limit and verify that changing a picture leaves the saved name and bio intact.
4. With another synthetic member, cancel a report, then submit one with a short note. Verify the admin sees the matching post and note. Confirm mute removes the post from Home. Unmute in Settings and verify it returns. Repeat with matching member numbers on a second host and check isolation.
5. With two networks saved, share from another app with Fatline closed, then open. Each time it must ask which network, and the post must appear only there. Cancel once. Make the chosen network unreachable and check that the choice returns with nothing sent. Start a draft, share again and check that the draft stays. With one network saved, a share opens the composer directly.
6. Vote, then switch networks straight away. The vote must land on the network that has the poll. Check that a muted member leaves Home, mention suggestions and Activity, and that Activity still lists people who joined beside replies.

## Long feed regression cases

Use a disposable network with at least 150 posts and 40 photos of different shapes, and delay feed pages by about a second and pictures by about a third of one.

1. Flick down hard, again and again. The list should keep going over each page boundary, and rows on screen shouldn’t change height as photos arrive.
2. Flick back up. Photos should be there at once, and the server should see no new requests for recent ones.
3. Far down the list, like a post, open a conversation and go back, and turn the phone. The same post should stay in the same place. Refresh returns to the top.
4. Make a page fail. The list should say so once and wait for a tap.
5. Switch networks while a page and photos are loading, then revoke the session from elsewhere and refresh. Nothing from the first network should appear or stay.

`PicturesTest` covers sharing one download, the memory limit and closing a session. `PostingUiTest` covers stable rows when a page is added.

## Draft and screenshot regression cases

1. Share a photo from an app that answers with another picture each time it is asked. It should be opened once, and the post should have the picture the composer showed.
2. Edit a draft’s link a dozen times, letting each preview load. The draft should hold one preview, and none once the link is gone.
3. Where you may take screenshots, turn the phone. They should be blocked until the network answers, then allowed again. Where you may not, they should stay blocked. Repeat with a slow network, turning again before it answers.

## Navigation and typing regression cases

1. Open a conversation, then a reply inside it. Back should go one conversation at a time. Tapping **Home** should go straight to the list, tapping it again to the top, and again should refresh.
2. On a slow network, open a conversation and go back before it loads. It should not appear later. Turn the network off and open Activity: it should say it couldn’t load and offer **Try again**, not that it is empty.
3. Turn the phone while typing in the Lobby, a search and your profile. The text should stay. Switch networks: none of it should follow.
4. Leave a draft with something in it. It should ask first. An empty one should just close.
5. Open a photo, zoom, turn the phone and swipe it away. The list should be where it was. Check that screenshots stay blocked there where the network blocks them.

`PostingUiTest` covers Back, a failed load and leaving a draft. Check the rest on a device.

## Review order

Review the JVM protocol and tests against [NETWORK.md](../docs/NETWORK.md) and [the Apple verifier](../apple/Shared/NetworkSignatures.swift). Check the merged manifest and runtime dependencies. The only dedicated crypto library is `org.bouncycastle:bcprov-jdk18on:1.87`, used through its lightweight APIs for Ed25519, ML-DSA-65 and BLAKE3. Do not replace Android’s global providers. Verify the upstream signing vectors and run the Worker integration test for any dependency update.

Use a locally generated debug key. Keep build outputs, Gradle caches, environment files and signing material untracked. Review the local Git author identity before sharing commits. A release needs a maintainer-controlled application ID, signing process, independent security review, accessibility testing and physical-device verification.

## Combined 0.1.7 evidence and open issues

The tested integration was reported to pass 50 unit tests, six instrumented tests and 13 synthetic flows on an ARM emulator, including upgrade, two-network share isolation, replies, polls, quotes, mentions and previews, text/link/photo sharing, retry idempotence and profile/mute/report/Activity regression flows. These counts describe the pinned tested build; this source-only proposal omits the offline notification-format test and wrapper binaries/scripts. No build was rerun while preparing this contribution. App and core production sources match that pinned build byte for byte.

On a physical Galaxy, browser passkey sign-in, posting/photos/stories and a real second-account join/reply were reported working. The 0.1.7 posting/reply experience improved, but feed scrolling can flash, stutter and stop during a fling. This is unresolved in this contribution. The emulator flows simulated the passkey callback; real website previews were not tested, profile-photo flows were not repeated for 0.1.7, and real-device accessibility and native admin-browser sign-in remain open. Desktop admin access worked. Push delivery is not included.
