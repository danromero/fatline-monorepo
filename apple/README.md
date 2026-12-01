# Fatline for iPhone

A SwiftUI app in one Xcode project. [`Shared`](Shared) holds the network client, signing, the feed's rows and the styles; [`iPhone`](iPhone) holds the screens; [`iPhoneNotify`](iPhoneNotify) is the notification extension that opens each network's sealed notes; the unit tests are in [`Tests`](Tests).

Fatline for Mac has ended: 0.4.1 is its last release, and a network's web app takes its place.

## Get it

[Join the beta on TestFlight](https://testflight.apple.com/join/SnTSSbrE). It needs iOS 27 or later.

## Build it

You need Xcode 27.2 and an Apple Developer account, because the app keeps its keys in the Keychain, which needs a signed build. Everything below runs from this folder.

```bash
cp Signing.local.example.xcconfig Signing.local.xcconfig
```

Put your team ID and a bundle ID you own in that file. Git ignores it. Debug builds are called Fatline Dev and add `.dev` to the bundle ID, so they can sit next to a released copy with their own memberships.

Open `Fatline.xcodeproj`, choose the **iPhone** scheme and a device or simulator, and run.

To try it against networks on your own computer, run `npm run demo:phone` in [`network`](../network): it starts a few networks and prints the `xcrun simctl launch` line that opens Fatline Dev in them.

## Test it

Replace `SIMULATOR_NAME` with an iOS 27 simulator from `xcrun simctl list devices`. This also runs the UI tests.

```bash
xcodebuild test -project Fatline.xcodeproj -scheme iPhone -destination 'platform=iOS Simulator,name=SIMULATOR_NAME'
```

## Ship it

The app ships through App Store Connect. Archive the **iPhone** scheme in Xcode and upload it from the Organizer.
