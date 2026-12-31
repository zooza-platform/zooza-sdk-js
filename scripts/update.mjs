/**
 * Takes in the live API document, if it changed: regenerates the code, compares it with the last release and raises the
 * version. Stops when the regions don't all serve the same document, so the SDK never offers what a region doesn't have.
 *
 *   node scripts/update.mjs                      reads the three regions
 *   node scripts/update.mjs <eu> <uk> <asia>     reads these addresses instead, to try it out
 *
 * In GitHub Actions it reports `changed`, `revision` and `version`. The change list goes to update.md (git-ignored).
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { compare, nextVersion } from "./lib/compare.mjs";

const DOCUMENT = "openapi/zooza_api_v3.json";
const run = (command, ...args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 2 ** 26 });
const report = (values) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join(""));
};

try {
  await update();
} catch (error) {
  console.error(`Not updated. ${error.message}`);
  process.exitCode = 1;
}

async function update() {
  const current = JSON.parse(readFileSync(DOCUMENT, "utf8"));
  const regions = current.servers.map((s, i) => ({ name: s.description, url: process.argv[2 + i] ?? `${s.url}/openapi.json` }));
  await Promise.all(
    regions.map(async (region) => {
      const response = await fetch(region.url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`${region.name} answered ${response.status}.`);
      region.document = await response.json();
      region.revision = region.document.info?.["x-zooza-revision"];
      // Each region lists only its own address. Ours has all three, and the SDK needs them.
      region.document.servers = current.servers;
      region.text = JSON.stringify(region.document);
    }),
  );

  const [first] = regions;
  if (regions.some((r) => r.text !== first.text)) {
    throw new Error(`The regions serve different documents: ${regions.map((r) => `${r.name} ${r.revision ?? "without a revision"}`).join(", ")}.`);
  }
  const { document, revision } = first;
  if (!/^[0-9a-f]{16}$/.test(revision ?? "")) throw new Error("The live document has no x-zooza-revision.");
  if (revision === current.info["x-zooza-revision"]) {
    console.log(`Nothing to do: the SDK is already built from ${revision}.`);
    report({ changed: false });
    return;
  }

  // Compared with the last release, not with main: an update that was merged but not released still counts.
  const tag = run("git", "tag", "--list", "v*", "--sort=-version:refname").split("\n")[0];
  if (!tag) throw new Error("There is no release tag to compare with. Fetch the tags.");
  const changes = compare(JSON.parse(run("git", "show", `${tag}:${DOCUMENT}`)), document);
  const version = nextVersion(tag.slice(1), changes);

  writeFileSync(DOCUMENT, `${JSON.stringify(document, null, 4)}\n`);
  process.stdout.write(run("node", "scripts/generate.mjs"));
  if (JSON.parse(readFileSync("package.json", "utf8")).version !== version) run("npm", "version", version, "--no-git-tag-version");
  writeFileSync("src/version.ts", readFileSync("src/version.ts", "utf8").replace(/"\d+\.\d+\.\d+"/, `"${version}"`));

  const section = (title, items) => (items.length ? `## ${title}\n\n${items.map((i) => `- ${i}`).join("\n")}\n\n` : "");
  writeFileSync(
    "update.md",
    `The API document changed to revision \`${revision}\`. Compared with ${tag}, the suggested version is **${version}**.\n\n` +
      section("Can break code", changes.breaking) +
      section("Added", changes.added) +
      (changes.breaking.length + changes.added.length ? "" : "Only texts changed.\n\n") +
      "Check before merging: a parameter that changed its meaning can't be found automatically. Merging publishes nothing; " +
      "that needs the Release workflow and an approval on npm.\n",
  );
  console.log(`${tag} → ${version}: ${changes.breaking.length} can break code, ${changes.added.length} added. See update.md.`);
  report({ changed: true, revision, version });
}
