// How fast the web app is, in numbers (design/web-networks-plan.md, step 5). Start the demo in one
// terminal, `npm run demo:web`, and run `npm run speed` in another. It drives this Mac's Chrome
// through the app as a person would and prints medians, in milliseconds:
//   - a cold open, signed out: nothing kept, to the sign-in screen and its code
//   - an open signed in: the feed this computer kept, and when the network first answered
//   - a click on a post: its pane with the post, then its replies
//   - typing in the composer: from each keystroke to the next frame
// SPEED_CPU=4 slows Chrome's processor four times, for an older computer. SPEED_BROWSER=webkit uses
// Playwright's WebKit, the engine Safari has (`npx playwright-core install webkit` first).
// SPEED_URL=https://… measures the cold open alone on a real network, where there's no stand-in phone.
import { chromium, webkit } from "playwright-core";
import type { BrowserContext, Page } from "playwright-core";

const base = (process.env.SPEED_URL ?? "http://localhost:8800").replace(/\/$/, "");
const local = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base);
const control = local ? `http://127.0.0.1:${Number(new URL(base).port) + 1}` : null;
const useWebkit = process.env.SPEED_BROWSER === "webkit";
const cpu = Number(process.env.SPEED_CPU) || 1;
const RUNS = 7;

/** Runs in the page before its own code: notes when each thing first shows, at the frame after it's in the document. */
function watch() {
  const marks: Record<string, number> = {};
  const wanted: Record<string, string> = {
    signIn: "[data-link]",
    code: "[data-link] svg, [data-link] canvas, [data-link] img",
    post: "main .post",
    activity: 'aside[aria-label="Activity"] .post',
  };
  const look = () => {
    for (const [name, selector] of Object.entries(wanted)) {
      if (name in marks || !document.querySelector(selector)) continue;
      marks[name] = -1;
      requestAnimationFrame(() => {
        const frame = new MessageChannel();
        frame.port1.onmessage = () => (marks[name] = performance.now());
        frame.port2.postMessage(0);
      });
    }
  };
  new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
  (window as unknown as { speed: Record<string, number> }).speed = marks;
}

const median = (values: number[]) => {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)]! : NaN;
};
const ms = (value: number) => (Number.isFinite(value) ? `${Math.round(value)} ms` : "not seen");
const line = (label: string, value: string) => console.log(`  ${label.padEnd(46)} ${value}`);

const marks = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { speed: Record<string, number> }).speed }));
const paint = (page: Page) => page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? NaN);
const settled = async (page: Page, name: string) => {
  await page.waitForFunction((mark) => ((window as unknown as { speed: Record<string, number> }).speed[mark] ?? -1) > 0, name, { timeout: 15_000 });
};

const browser = await (useWebkit ? webkit.launch() : chromium.launch({ channel: "chrome" }));
const fresh = async (): Promise<BrowserContext> => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await context.addInitScript(watch);
  return context;
};
const slowed = async (page: Page) => {
  if (cpu > 1 && !useWebkit) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu });
};

console.log(`${base}, ${useWebkit ? "WebKit" : "Chrome"} ${browser.version()}${cpu > 1 ? `, processor slowed ${cpu} times` : ""}, medians of ${RUNS}`);

// A cold open, signed out: a new profile each time, so nothing is kept and no service worker runs.
{
  const first: number[] = [], screen: number[] = [], code: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const context = await fresh();
    const page = await context.newPage();
    await slowed(page);
    await page.goto(base + "/", { waitUntil: "commit" });
    await settled(page, "code");
    const seen = await marks(page);
    first.push(await paint(page));
    screen.push(seen.signIn ?? NaN);
    code.push(seen.code ?? NaN);
    await context.close();
  }
  console.log("Cold open, signed out, nothing kept");
  line("first paint", ms(median(first)));
  line("the sign-in screen", ms(median(screen)));
  line("its code, drawn", ms(median(code)));
}

if (control) {
  const context = await fresh();
  const page = await context.newPage();
  await slowed(page);
  await page.goto(base + "/");
  await settled(page, "code");
  const link = await page.getAttribute("[data-link]", "data-link");
  const key = link?.match(/\/w\/(0x[0-9a-f]{64})/)?.[1];
  if (!key) throw new Error("The sign-in screen showed no link.");
  const approved = Date.now();
  const answer = await fetch(`${control}/approve?key=${key}`);
  if (!answer.ok) throw new Error(`The stand-in phone answered ${answer.status}: start \`npm run demo:web\` first.`);
  await page.waitForSelector("main .post", { timeout: 15_000 });
  console.log("Signing in by scanning");
  line("from the phone's Approve to the feed", `${ms(Date.now() - approved)} (the browser asks every 2 s)`);
  // The service worker takes the page over and keeps the app's files before the opens below.
  await page.evaluate(() => navigator.serviceWorker?.ready.then(() => undefined));
  await page.waitForTimeout(500);

  // An open signed in: the same profile again, with the feed it kept.
  {
    const first: number[] = [], feed: number[] = [], activity: number[] = [], asked: number[] = [], answered: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      await page.reload({ waitUntil: "commit" });
      await settled(page, "post");
      await page.waitForLoadState("networkidle");
      const seen = await marks(page);
      const calls = await page.evaluate(() =>
        (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
          .filter((entry) => entry.name.includes("/api/v1/"))
          .map((entry) => [entry.startTime, entry.responseEnd] as const));
      first.push(await paint(page));
      feed.push(seen.post ?? NaN);
      activity.push(seen.activity ?? NaN);
      asked.push(Math.min(...calls.map((call) => call[0])));
      answered.push(Math.min(...calls.map((call) => call[1])));
    }
    console.log("Open, signed in, with what this computer kept");
    line("first paint", ms(median(first)));
    line("the feed's first post", ms(median(feed)));
    line("Activity's first line", ms(median(activity)));
    line("the network first asked", ms(median(asked)));
    line("the network first answered", ms(median(answered)));
    const before = feed.filter((time, index) => time < answered[index]!).length;
    line("the feed was up before any answer", `${before} of ${RUNS} opens`);
  }

  // A click on a post: its pane with the post in it, then its replies from the network (or from what's kept).
  {
    await page.evaluate(() => {
      const state = { clicked: 0, pane: 0, replies: 0 };
      (window as unknown as { clicks: typeof state }).clicks = state;
      addEventListener("click", () => Object.assign(state, { clicked: performance.now(), pane: 0, replies: 0 }), true);
      const framed = (note: () => void) => requestAnimationFrame(() => {
        const frame = new MessageChannel();
        frame.port1.onmessage = note;
        frame.port2.postMessage(0);
      });
      new MutationObserver(() => {
        const pane = document.querySelector('aside[aria-label="Post"]');
        if (!state.clicked || !pane) return;
        if (!state.pane && pane.querySelector(".opened")) { state.pane = -1; framed(() => (state.pane = performance.now() - state.clicked)); }
        if (!state.replies && pane.querySelector(".scroll .post")) { state.replies = -1; framed(() => (state.replies = performance.now() - state.clicked)); }
      }).observe(document, { childList: true, subtree: true });
    });
    const pane: number[] = [], replies: number[] = [], again: number[] = [];
    const links = page.locator('main .post a[href^="/p/"]');
    const count = Math.min(await links.count(), 12);
    for (let pass = 0; pass < 2; pass++) {
      for (let index = 0; index < count; index++) {
        const target = links.nth(index);
        await target.scrollIntoViewIfNeeded();
        await target.click({ position: { x: 4, y: 4 } });
        await page.waitForFunction(() => (window as unknown as { clicks: { pane: number } }).clicks.pane > 0, undefined, { timeout: 5_000 });
        await page.waitForTimeout(250);
        const took = await page.evaluate(() => ({ ...(window as unknown as { clicks: { pane: number; replies: number } }).clicks }));
        if (pass === 0) {
          pane.push(took.pane);
          if (took.replies > 0) replies.push(took.replies);
        } else if (took.replies > 0) again.push(took.replies);
        await page.locator('aside[aria-label="Post"] .head a').click();
        await page.waitForSelector('aside[aria-label="Activity"]');
      }
    }
    console.log(`A click on a post (${count} posts)`);
    line("its pane, with the post", ms(median(pane)));
    line(`its replies, first time (${replies.length} had some)`, ms(median(replies)));
    line("its replies, opened again", ms(median(again)));
  }

  // Typing in the composer: each keystroke to the frame that shows it.
  {
    await page.evaluate(() => {
      const waits: number[] = [];
      (window as unknown as { typed: number[] }).typed = waits;
      addEventListener("input", () => {
        const began = performance.now();
        requestAnimationFrame(() => {
          const frame = new MessageChannel();
          frame.port1.onmessage = () => waits.push(performance.now() - began);
          frame.port2.postMessage(0);
        });
      }, true);
    });
    const field = page.locator("main textarea.write");
    await field.click();
    const text = "Block party is Saturday at four. Bring a chair, and tell @he if you can lend a table or a grill. ";
    await page.keyboard.type(text + text, { delay: 25 });
    await page.waitForTimeout(200);
    const waits = (await page.evaluate(() => [...(window as unknown as { typed: number[] }).typed])).sort((a, b) => a - b);
    console.log(`Typing in the composer (${waits.length} keystrokes, with a name suggested on the way)`);
    line("a keystroke to its frame", ms(median(waits)));
    line("the slowest one in twenty", ms(waits[Math.floor(waits.length * 0.95)] ?? NaN));
    line("the slowest", ms(waits.at(-1) ?? NaN));
    await field.fill("");
  }
  await context.close();
} else {
  console.log("Signed-in numbers need the demo's stand-in phone: `npm run demo:web`, then `npm run speed`.");
}

await browser.close();
