// Tells Bing and other IndexNow search engines which pages changed.
// Usage: node scripts/indexnow.mjs [previous-commit] [--dry-run]
// Compares src/lastmod.json with the version in that commit. Without a commit,
// or if it had no such file, every page is sent.

import { execFileSync } from "node:child_process";
import fs from "node:fs";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const previous = args.find((a) => !a.startsWith("--"));

const build = fs.readFileSync("build.js", "utf8");
const base = build.match(/baseUrl: "([^"]+)"/)[1];
const key = build.match(/indexNowKey: "([0-9a-f]+)"/)[1];

const git = (...a) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
let before = {};
try {
  // The first commit with this script starts by sending everything.
  if (previous && git("ls-tree", previous, "scripts/indexnow.mjs")) before = JSON.parse(git("show", `${previous}:src/lastmod.json`));
} catch {
  console.log(`No page list in ${previous}: sending every page.`);
}
const now = JSON.parse(fs.readFileSync("src/lastmod.json", "utf8"));
const changed = Object.keys({ ...before, ...now }).filter((route) => before[route]?.[0] !== now[route]?.[0]);
console.log(`${changed.length} changed page(s) of ${Object.keys(now).length}`);
changed.slice(0, 10).forEach((r) => console.log(`  ${base}${r}`));

if (changed.length && !dryRun) {
  const send = () =>
    fetch("https://api.indexnow.org/indexnow", {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: new URL(base).host,
        key,
        keyLocation: `${base}/${key}.txt`,
        urlList: changed.map((r) => base + r)
      })
    });
  // The first time, the search engines need a few minutes to check the key file
  // and answer 403 meanwhile. Being busy (429, 5xx) also passes.
  let res = await send();
  for (let tries = 1; !res.ok && (res.status === 403 || res.status === 429 || res.status >= 500) && tries < 10; tries++) {
    console.log(`IndexNow answered ${res.status}, trying again in a minute`);
    await new Promise((done) => setTimeout(done, 60_000));
    res = await send();
  }
  console.log(`IndexNow answered ${res.status} ${await res.text()}`);
  if (!res.ok) process.exit(1);
}
