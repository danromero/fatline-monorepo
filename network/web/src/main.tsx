import { render } from "preact";
import { boot, route } from "./app.ts";
import { useApp } from "./ui/bits.tsx";
import { ActivityColumn, BrowsersPane, FeedColumn, LeavePane, MemberPane, MembersColumn, Notice, PasskeysPane, ProfilePane, Rail, SettingsColumn, ThreadPane, UpdatesPane, Viewer } from "./ui/columns.tsx";
import { AskFinish, Finishing, InviteWait, JoinAccount, Left, NotApproved, PasskeyStep, SignedOut, SignIn, Waiting } from "./ui/steps.tsx";

// Asked before anything is drawn: what this computer kept is on screen by the first frame, and the
// network's answers replace it as they arrive.
void boot();

function App() {
  const { phase, path, invite, inviteState, accounts } = useApp();
  if (phase === "loading") return null;
  if (phase === "finishing") return <Finishing />;
  if (phase === "passkey") return <PasskeyStep />;
  if (phase === "ask") return <AskFinish />;
  // An invite that can open an account here joins with a username and a passkey; any other, with the
  // code. Until its answer comes, or when it couldn't be read, it says so instead.
  if (phase === "out") {
    if (!route(path).invite) return <SignIn />;
    // Only a network that keeps accounts waits for the invite's answer: anywhere else the code to scan
    // shows at once, and stays when the answer can't be read, as before.
    if (accounts && inviteState !== "ready") return <InviteWait />;
    return invite?.accounts ? <JoinAccount /> : <SignIn />;
  }
  if (phase === "pending") return <Waiting />;
  if (phase === "refused") return <NotApproved />;
  if (phase === "ended") return <SignedOut />;
  if (phase === "left") return <Left />;
  const { main, post, member, browsers, passkeys, profile, leave, updates } = route(path);
  return (
    <div class="app">
      <Rail />
      {main === "activity" ? <ActivityColumn /> : main === "members" ? <MembersColumn /> : main === "settings" ? <SettingsColumn /> : <FeedColumn />}
      {/* With nothing open the right column stays, empty, so the tab never moves when something opens. */}
      {post ? <ThreadPane /> : member ? <MemberPane fid={member} /> : browsers ? <BrowsersPane /> : passkeys ? <PasskeysPane /> : profile ? <ProfilePane /> : leave ? <LeavePane /> : updates ? <UpdatesPane /> : <div class="pane" />}
      <Viewer />
      <Notice />
    </div>
  );
}

render(<App />, document.getElementById("app")!);

// The service worker keeps the app itself, so the next visit needs no network to start.
if ("serviceWorker" in navigator) addEventListener("load", () => void navigator.serviceWorker.register("/sw.js").catch(() => {}));
