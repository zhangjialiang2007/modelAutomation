#!/usr/bin/env node
/**
 * Bootstrap an empty GitHub repo so electron-builder can create Releases.
 * Usage (same shell as publish):
 *   $env:GH_TOKEN="..."
 *   node apps/desktop/scripts/bootstrap-github-repo.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"),
);
const publish = pkg.build?.publish || {};
const owner = publish.owner || "Zkxoff";
const repo = publish.repo || "AgentModelZK";
const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim();

if (!token) {
  console.error("请先设置 GH_TOKEN");
  process.exit(1);
}

const readmePath = path.join(__dirname, "../release-repo-seed/README.md");
const content = fs.readFileSync(readmePath, "utf8");
const body = {
  message: "chore: seed repo for GitHub Releases",
  content: Buffer.from(content, "utf8").toString("base64"),
  branch: "main",
};

const url = `https://api.github.com/repos/${owner}/${repo}/contents/README.md`;
const res = await fetch(url, {
  method: "PUT",
  headers: {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json",
  },
  body: JSON.stringify(body),
});

const text = await res.text();
if (!res.ok) {
  console.error(`GitHub API ${res.status}: ${text}`);
  process.exit(1);
}
console.log(`OK: seeded https://github.com/${owner}/${repo} (main/README.md)`);
console.log("下一步: pnpm --filter @agent/desktop dist:publish");
