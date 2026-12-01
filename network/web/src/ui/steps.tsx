import { useEffect, useRef, useState } from "preact/hooks";
import { checkAgain, checkUsername, finishAgain, startOverEntry, startOverWarns, joinWithPasskey, previewInvite, readyPasskeySignIn, readyToJoin, route, savePasskeyStep, signInWithPasskey, skipPasskeyStep, startLink, startOver, stopLink } from "../app.ts";
import { nameAtOnce, nameLine } from "../lib/names.ts";
import type { NameCheck } from "../lib/names.ts";
import { Icon, Link, Mark, useApp } from "./bits.tsx";

/** Where someone without Fatline gets it: the iPhone beta. */
const TESTFLIGHT = "https://testflight.apple.com/join/SnTSSbrE";

/**
 * Signing in: the brand's green, with the title and a code for an iPhone to scan on a paper card, and
 * Download TestFlight at the foot. Option B on the sign-in canvas
 * (https://claude.ai/artifact/VnDxpQibHAFFBxPfc9FguG), picked November 25, 2026. A fresh code replaces
 * it every two minutes. There's no other way in: the recovery phrase is the whole Farcaster account,
 * and a page served by a network is no place to type it.
 */
export function SignIn() {
  const { link, invite, path, offline, accounts, signInProblem } = useApp();
  const [code, setCode] = useState<{ d: string; size: number } | null>(null);
  const [busy, setBusy] = useState(false);
  // Why the last sign-in ended here, said once.
  const [problem, setProblem] = useState(signInProblem);
  const joining = route(path).invite !== null;
  // With accounts, a passkey comes first and the code under it (WebSignIn). Joining keeps today's screen.
  const passkey = accounts && !joining;
  useEffect(() => {
    void startLink();
    return stopLink;
  }, []);
  useEffect(() => {
    if (passkey) readyPasskeySignIn();
  }, [passkey]);
  const usePasskey = async () => {
    setBusy(true);
    setProblem("");
    const trouble = await signInWithPasskey();
    setBusy(false);
    if (trouble) setProblem(trouble);
  };
  useEffect(() => {
    let current = true;
    setCode(null);
    // The code's drawing is loaded here, so no other screen carries it.
    if (link) void import("../lib/qr.ts").then(({ qrMatrix, qrPath }) => { const matrix = qrMatrix(link.url); if (current) setCode({ d: qrPath(matrix), size: matrix.length }); });
    return () => void (current = false);
  }, [link?.url]);
  return (
    <div class="door">
      <main class="signin">
        <div class="group">
          <Mark name={invite?.name ?? "Fatline"} />
          <div class="head2">
            <h1 class="display">{joining ? `Join ${invite?.name ?? "this network"}` : "Sign in to Fatline"}</h1>
            {joining && invite?.invitedBy ? <p class="secondary">{invite.invitedBy} invited you.</p> : null}
            {passkey ? <p class="secondary">{location.host}</p> : null}
          </div>
        </div>
        {passkey ? (
          <>
            <div class="action">
              <button class="btn" disabled={busy} onClick={() => void usePasskey()}>{busy ? "Signing In…" : "Use Your Passkey"}</button>
              {problem ? <p class="meta strong-door" role="alert">{problem}</p> : <p class="meta">Touch ID here, or the passkey on your phone.</p>}
            </div>
            <p class="or meta">or scan with Fatline on your iPhone</p>
          </>
        ) : null}
        <div class="group">
          <div class={`qr${passkey ? " small" : ""}${offline ? " faded" : ""}`} role="img" aria-label="A code to scan with your iPhone's camera" data-link={link?.url}>
            {code ? <svg viewBox={`0 0 ${code.size} ${code.size}`} shape-rendering="crispEdges"><path d={code.d} /></svg> : null}
          </div>
          {offline ? <p class="meta">You're offline. The code works once you're back.</p> : null}
        </div>
        {passkey ? <p class="meta">No passkey and no phone? Ask your admin for a welcome-back link.</p> : null}
      </main>
      <a class="foot textlink meta" href={TESTFLIGHT} target="_blank" rel="noopener noreferrer">Download TestFlight</a>
    </div>
  );
}

/** How long the username box waits after the last letter before asking the network. */
const CHECK_AFTER_MS = 300;

/**
 * Joining from an invite with no phone (WebJoin, on the relaunch canvas): a username, checked as it's
 * typed, then Join with a Passkey, which opens the account, signs in, and asks the browser for a
 * passkey. Shown only for an invite whose answer says it can open an account here.
 */
export function JoinAccount() {
  const { invite, offline, joinProblem } = useApp();
  // Back from Finishing when the network wouldn't open the account: the name it asked for, and why.
  const [typed, setTyped] = useState(joinProblem?.username ?? "");
  const [check, setCheck] = useState<NameCheck>({ state: "empty" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(joinProblem?.message ?? "");
  const asked = useRef("");
  useEffect(readyToJoin, []);
  useEffect(() => {
    const now = nameAtOnce(typed);
    asked.current = typed;
    if (now) return void setCheck(now);
    setCheck({ state: "checking", name: typed.trim().replace(/^@/, "").toLowerCase() });
    const timer = setTimeout(() => void checkUsername(typed).then((answer) => asked.current === typed && setCheck(answer)), CHECK_AFTER_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  const join = async (event: Event) => {
    event.preventDefault();
    if (busy || check.state === "empty" || check.state === "problem") return;
    setBusy(true);
    setProblem("");
    // On its way, the screen is Finishing; a refusal comes back here with joinProblem.
    const trouble = await joinWithPasskey(typed);
    setBusy(false);
    if (trouble) setProblem(trouble);
  };
  const name = invite?.name ?? "this network";
  return (
    <div class="door">
      <main class="signin">
        <div class="group">
          <Mark name={name} />
          <div class="head2">
            <h1 class="display">{invite?.invitedBy ? `${invite.invitedBy} invited you to ${name}` : `Join ${name}`}</h1>
            <p class="secondary">A private network. No email, no phone number: you pick a username, and this browser saves a passkey.</p>
          </div>
        </div>
        <form class="join" onSubmit={(event) => void join(event)}>
          <div class="field">
            <label class="meta strong" for="join-username">Username</label>
            <div class="namebox">
              <span class="at" aria-hidden="true">@</span>
              <input id="join-username" type="text" value={typed} maxLength={40} autocomplete="username" autocapitalize="none" spellcheck={false} aria-describedby="join-username-line" onInput={(event) => setTyped((event.currentTarget as HTMLInputElement).value)} />
              {check.state === "free" ? <span class="ok" role="img" aria-label="Free"><Icon name="check" size={20} /></span> : null}
            </div>
            <p class="meta" id="join-username-line" aria-live="polite">{nameLine(check)}</p>
          </div>
          <div class="action">
            <button class="btn" disabled={busy || check.state === "empty" || check.state === "problem"}>{busy ? "Joining…" : "Join with a Passkey"}</button>
            {problem ? <p class="meta strong-door" role="alert">{problem}</p> : <p class="meta">{offline ? "You're offline. Joining works once you're back." : "Your browser asks for Touch ID, your phone, or a security key."}</p>}
          </div>
        </form>
        <p class="meta">Already a member? <Link class="textlink" href="/">Sign in</Link></p>
      </main>
    </div>
  );
}

/**
 * A step in the join screen's look: the network's mark, a title and a line, a button, maybe a second,
 * and a line under them for what went wrong.
 */
function DoorStep(props: { name: string; title: string; line: string; button?: string; busy?: string; working?: boolean; onClick?: () => void; second?: string; onSecond?: () => void; note?: string }) {
  return (
    <div class="door">
      <main class="signin">
        <div class="group">
          <Mark name={props.name} />
          <div class="head2"><h1 class="display">{props.title}</h1><p class="secondary">{props.line}</p></div>
        </div>
        {props.button || props.second ? (
          <div class="action">
            {props.button ? <button class="btn" disabled={props.working} onClick={props.onClick}>{props.working && props.busy ? props.busy : props.button}</button> : null}
            {props.second ? <button class="btn quiet" disabled={props.working} onClick={props.onSecond}>{props.second}</button> : null}
            {props.note ? <p class="meta strong-door" role="alert">{props.note}</p> : null}
          </div>
        ) : props.note ? <p class="meta" aria-live="polite">{props.note}</p> : null}
      </main>
    </div>
  );
}

/** An invite link while its answer comes, or why it couldn't be read, with Try Again. Never the code to scan in its place. */
export function InviteWait() {
  const { inviteState, path } = useApp();
  const code = route(path).invite ?? "";
  if (inviteState === "loading") return <DoorStep name="Fatline" title="Opening your invite" line="One moment." />;
  const line = inviteState === "offline" ? "You're offline. Try again when you're back." : inviteState === "busy" ? "Lots of sign-ins from this address. Try again in a minute." : "The network didn't answer. Try again.";
  return <DoorStep name="Fatline" title="Couldn't open the invite" line={line} button="Try Again" onClick={() => void previewInvite(code)} />;
}

/**
 * Finishing: an account opened, or a device a passkey or a welcome-back link let in, on its way to a session. It carries on
 * from the step that stopped, so the name and the key are never thrown away. Start Over is offered only for a kept entry.
 */
export function Finishing() {
  const { finishing, invite } = useApp();
  const working = finishing?.working ?? true;
  const title = finishing?.kind === "opening" ? "Finishing your account" : "Signing you in";
  return (
    <>
      <DoorStep name={invite?.name ?? "Fatline"} title={working ? `${title}…` : title} line={finishing?.line || (working ? "One moment." : "It stopped partway. Try again to carry on.")}
        button="Try Again" busy="Working…" working={working} onClick={() => void finishAgain()} />
      {/* Not for a browser that's already a device of its account: starting over would drop its keys. */}
      {working || finishing?.kind === "session" ? null : <StartOver />}
    </>
  );
}

/**
 * The quiet way out of Finishing and "Finish …?": the kept entry goes. When an account may already be
 * open for it, it asks first, since starting over leaves that account with no way in from here; and
 * when a welcome-back link may already be spent, since starting over means asking for a new one.
 */
function StartOver() {
  const [warning, setWarning] = useState<string | null>(null);
  const click = async () => {
    const words = warning ? null : await startOverWarns();
    if (words) return setWarning(words);
    await startOverEntry();
  };
  return (
    <div class="door-foot">
      {warning ? <p class="meta" role="alert">{warning}</p> : null}
      <button class="textlink meta" onClick={() => void click()}>{warning ? "Start Over Anyway" : "Start Over"}</button>
    </div>
  );
}

/** A kept entry left a while, or a passkey sign-in, found on a visit: it carries on only when asked to. */
export function AskFinish() {
  const { asking, invite } = useApp();
  return (
    <>
      <DoorStep name={invite?.name ?? "Fatline"} title={asking?.question ?? "Finish signing in?"} line="This browser started and didn't finish."
        button="Continue" onClick={() => void finishAgain()} />
      <StartOver />
    </>
  );
}

/**
 * The passkey, a step of its own after joining, so its click goes straight to the browser's prompt with
 * options asked ahead. Not Now goes on into the app; Settings › Passkeys offers it again.
 */
export function PasskeyStep() {
  const { invite } = useApp();
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState("");
  const save = async () => {
    setWorking(true);
    setProblem("");
    const trouble = await savePasskeyStep();
    setWorking(false);
    if (trouble) setProblem(trouble);
  };
  return (
    <DoorStep name={invite?.name ?? "Fatline"} title="Save a passkey" line="It's how you get back in on a new browser, or after clearing this one. Without one, only your admin can let you back in."
      button="Save a Passkey" busy="Saving…" working={working} onClick={() => void save()} second="Not Now" onSecond={skipPasskeyStep} note={problem} />
  );
}

function Notice(props: { title: string; line: string; note?: string; button: string; onClick: () => void; primary?: boolean; quiet?: boolean }) {
  return (
    <div class="center">
      <main class="signin">
        <div class="group">
          <Mark name="Fatline" />
          <div class="head2"><h1 class="title">{props.title}</h1><p class="secondary">{props.line}</p></div>
        </div>
        <div class="group">
          <button class={`btn${props.primary ? "" : " out"}`} onClick={props.onClick}>{props.button}</button>
          {props.note ? <p class="meta">{props.note}</p> : null}
        </div>
      </main>
    </div>
  );
}

export function Waiting() {
  const { offline } = useApp();
  return <Notice title="Waiting for an admin" line="The network has your request. You're let in as soon as it's approved." note={offline ? "You're offline." : "The admin will see your Farcaster username and picture."} button="Check Again" onClick={() => void checkAgain()} />;
}

export function NotApproved() {
  return <Notice title="Not approved" line="The network's admin didn't approve your request. Ask whoever invited you for a new link." button="Start Over" onClick={startOver} />;
}

/**
 * After leaving. Coming back from here takes an invite's link: the iPhone that would approve this
 * browser left with it, so the plain code has nothing to scan it.
 */
export function Left() {
  const { left } = useApp();
  return <Notice title={left ? `You left ${left}` : "You left"} line="Your posts, replies, and likes there are deleted." note="To come back, open an invite link, or ask from Fatline on your iPhone." button="Done" onClick={startOver} />;
}

export function SignedOut() {
  return <Notice title="You're signed out" line="This browser was signed out from another device." note="The posts kept on this computer were removed with it." button="Sign In" onClick={startOver} primary />;
}
