# Fatline for Android

A native Kotlin and Jetpack Compose client for multiple independent self-hosted networks, with one active at a time. This is an experimental community build. Use a test account while checking a new build. Android 9 or later is required.

The reference protocol is [Fatline networks](../docs/NETWORK.md) at [a68e9c3](https://github.com/danromero/fatline-monorepo/tree/a68e9c3bace89990f690093a831c28393326b59a). The Android app works with a network’s own accounts. It doesn’t require an account at fatline.tech.

## Try the app

1. Install the optimized build using the steps below. Open **Fatline** from the launcher.
2. Enter your network’s HTTPS address, paste an invite link or enter `CODE@host`. Confirm the exact host before **Continue to sign in** or **Check network**. Checking an invite sends its code to that host. Reject unexpected links. If you already have an account there, choose **Already joined? Sign in instead** to skip sending an old code.
3. **Already a member?** Choose **Sign in with browser**, then **Sign In with Passkey** on your network’s page. Approve the passkey and return to Fatline when the browser asks. A screen lock and a credential provider with your network passkey are needed. If Android offers multiple handlers for the callback, choose the copy of Fatline you installed.
4. **Joining for the first time?** On a network that supports Android web enrollment, choose **Join in browser**, pick a username and save your passkey. Choose **Back to Fatline**, then follow step 3. If the browser stays open or the app restarted, return to Fatline and enter just the network address. The stock invite page at this revision asks Android users to use a computer. In that case, open the original invite there and use a passkey provider available on your phone. A build associated with this host can also create the account in the app with **Create account with passkey**.
5. If you lost access and requested a one-time welcome-back link from your admin, paste it, check the host and confirm **Use recovery link**. Protect that link like a password. Recovery uses the link once. Arrange a working passkey before signing out.
6. On Home, use the pencil to post. Tap a post for the conversation, the speech bubble to reply, the heart to like it, or the bookmark to save it. Tap a photo to see it full screen, where you can zoom and swipe. **Add photo** sits under what you write, in posts, replies and stories. The photo picker grants access to selected photos. Tap **You** at the start of the stories row to share for a day. Open a story from its ring. Tap the left third to go back or the right side to go forward. Hold to pause, swipe sideways between people or down to close. Your own stories show viewers and a delete action. Open **Activity** for replies, quotes, mentions and likes. **Lobby** appears where the Lobby is enabled. Use the top-left menu for Members, Saved and Settings. The magnifying glass on Home opens post search. Hold a post, or open **More** on it, to copy its link, mute or report its author, or delete your own. Saved references are encrypted locally and cleared on sign-out. Pull down or use the refresh icon for updates.
   * **Polls**: in a new post choose **Add poll**, ask a question and fill in two to four options. Tap a bar to vote or move your vote, and the vote count to see who voted. Networks turn polls on or off.
   * **Quotes**: choose **Copy link** on a post, then paste it into a new post or reply. It becomes a card. Links to other networks stay links.
   * **Mentions**: type `@` and choose a name.
   * **Link previews**: your phone reads the first HTTPS link in a new post and attaches its title, description and picture. Use × to leave the card out.
   * **Sharing**: choose Fatline in another app’s share sheet to start a post from text, a link or one photo. With several networks, choose which one first. Check the network and account at the top, then post. Nothing is sent before that.
   * **Replies**: a line joins a reply to the post it answers. Where there is no line, the reply names whom it answers. Tap the faces to open the replies between.
7. Under **Menu → Settings**, an authenticated admin can use **Manage Network** to open the network’s admin page and invite friends. The link is single use and expires after 60 seconds. The browser admin session lasts up to 12 hours. If the browser says you’re signed out, refresh once or return to Settings and choose **Reopen Members in browser**. This opens the clean members address without resending the one-time token. It requires the browser to retain the admin cookie. Members can revoke another device or sign out. Signing out revokes the current network key on the server and then erases the local keys. **Forget on this phone** is an offline fallback. It only erases local data. Revoke the device from another session too. Web enrollment can leave the browser signed in as a separate device. Check your devices and sign out there separately if necessary.

## Known admin sign-in issue

On a physical Galaxy, **Manage Network** opened the browser but the admin page reported that the user was signed out. Desktop administration worked. The emulator’s Chromium browser shell accepted the one-time link and kept the cookie. The cause on the phone is unresolved. Reopening Members can only reuse a cookie the browser already accepted. Keep an alternative way to access the admin pages.

Under **Menu → Settings → Edit profile**, the name and bio are saved together. Changing your picture updates this network immediately. The system picker grants access to only the selected photo. Pictures are converted to still JPEGs.

On another member’s post, open **More** to mute the author or report the post. Muting applies only to this network. Undo it from Members or **Settings → Muted on this network**. Reports identify you and the post to your network admin and can include a note.

## Switching networks

Open the network menu and choose **Add Network**. Enter a different host or invite and complete that network’s sign-in. Reopen the menu to switch by exact hostname. Each saved host has its own keys and saved posts. A switch drops unfinished drafts and handoffs and checks access before showing the selected feed. Finish a send before switching. If access fails, select another saved network on the recovery screen.

Upgrading from 0.1.3 adopts the existing account and saved posts in place. Sign-out and local forgetting apply only to the selected membership. Each host supports one saved account at a time. There is no shared feed.

## Build and install

Use JDK 17 for the app build and JDK 21 for the Robolectric unit tests, Android platform 36, Build Tools 35.0.0 and Platform Tools. Install them through the Android Studio SDK Manager after reviewing the [SDK terms](https://developer.android.com/studio/terms). Set `ANDROID_HOME` to your SDK directory or create an untracked `local.properties` with `sdk.dir`. Open `android/` as the Gradle project. Install Gradle 8.13 separately and verify its official distribution checksum. This source-only contribution does not include wrapper binaries or scripts. No signing files, Cloudflare credentials or production environment are required.

```sh
cd android
gradle :app:assembleOptimized
shasum -a 256 app/build/outputs/apk/optimized/app-optimized.apk
```

`optimized` is for phones. It is the same app as `debug`, with the same ID and your local debug key, so either one updates the other. Unused library code is left out, which makes it about a tenth of the size and quicker to open, and a debugger or `adb run-as` can’t look inside it. Use `assembleDebug` for development.

On a Galaxy, download the verified APK to **Downloads**, open **My Files → Downloads**, tap the file and select **Install**. If prompted, search Settings for **Install unknown apps** and allow only My Files for this one installation. Turn that permission off again afterward. If device policy or Auto Blocker prevents the install, stop and check the [Samsung instructions](https://www.samsung.com/us/support/troubleshoot/TSG10005233/) or use a separate test device. Keep Play Protect enabled.

Alternatively, with a temporary USB debugging connection to a device you own, authorize your computer on the phone and confirm its serial with [adb](https://developer.android.com/tools/adb). Replace `SERIAL` with that serial.

```sh
adb devices
adb -s SERIAL install -r app/build/outputs/apk/optimized/app-optimized.apk
adb -s SERIAL shell am start -n tech.fatline.android.debug/tech.fatline.android.MainActivity
```

Turn off USB debugging afterward. A different debug certificate cannot update an existing install. Before removing an old copy, verify your passkey and sign out. Uninstalling loses local keys. Neither build is a release: both are signed with a debug key.

## Optional native passkeys

The generic build uses the upstream [browser handoff](../docs/NETWORK.md#passkeys). The challenge is tied to a fresh device key. The app validates the callback against its active attempt and submits the answer itself. Neither an embedded WebView nor access to browser storage is needed.

For a network operator who wants native passkeys on Android 14 or later, a separate Worker change is required. The stock server supports browser sign-in. Leave the host property unset on stock networks. Review [Android association requirements](https://developer.android.com/identity/credential-manager/prerequisites) and [Android WebAuthn origins](https://developer.android.com/identity/passkeys/create-passkeys). This is a trust decision. Use a dedicated signing key for one app. Every package signed by that key has the same Android WebAuthn origin.

* Set Gradle property `fatlinePasskeyHost` to the lowercase DNS host without a scheme or path, for example `-PfatlinePasskeyHost=friends.example.org`. Leave it unset for the generic browser build.
A compatible host must publish the exact app identity and signing certificate through Digital Asset Links and verify the corresponding Android origin. Never associate a debug certificate with a real network.

## Development and review

* `core/` contains strict host and callback validation, HTTP framing, signing, protobuf verification and the API client. All signing algorithms use the pinned Bouncy Castle lightweight APIs. The app uses Android’s built-in JSON implementation and HTTPS stack. No global crypto provider is replaced.
* `app/` contains the launcher, navigation, Credential Manager, vault, image handling, Compose UI, unit tests and instrumentation tests.
* [Testing](TESTING.md) describes the synthetic Worker and device checklist. [Security](SECURITY.md) covers trust boundaries and remaining gaps. [Contribution plan](CONTRIBUTING.md) covers review order and signing.
