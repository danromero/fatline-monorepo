// The web app's size limits (design/web-networks-plan.md). `npm run size` fails when the first view,
// as a browser gets it compressed, goes over them: the script the document loads at once, and its styles.
// Code loaded later, such as the sign-in code's drawing, is listed and not counted.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { brotliCompressSync } from "node:zlib";

const LIMITS = { script: 40_000, styles: 10_000 };
const dist = fileURLToPath(new URL("./dist/", import.meta.url));
const size = (file: string) => brotliCompressSync(readFileSync(dist + file)).length;
const html = readFileSync(dist + "index.html", "utf8");
const first = [...html.matchAll(/"\/(app\/[A-Za-z0-9._-]+)"/g)].map((match) => match[1]!);
const script = first.filter((file) => file.endsWith(".js")).reduce((total, file) => total + size(file), 0);
const styles = first.filter((file) => file.endsWith(".css")).reduce((total, file) => total + size(file), 0);
const later = readdirSync(dist + "app").filter((file) => file.endsWith(".js") && !first.includes(`app/${file}`));

const kb = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
console.log(`First view: ${kb(script)} of script (limit ${kb(LIMITS.script)}), ${kb(styles)} of styles (limit ${kb(LIMITS.styles)}), compressed.`);
for (const file of later) console.log(`Loaded later: ${file}, ${kb(size(`app/${file}`))}`);
console.log(`Service worker: ${kb(size("sw.js"))}`);
if (script > LIMITS.script || styles > LIMITS.styles) {
  console.error("Over the limit.");
  process.exit(1);
}
