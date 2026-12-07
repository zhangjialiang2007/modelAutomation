#!/usr/bin/env node
/**
 * Ensure GitHub tag v{version} exists (required for published Releases).
 *
 *   $env:GH_TOKEN="..."
 *   node apps/desktop/scripts/ensure-github-tag.mjs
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
const version = String(pkg.version || "").trim();
const tag = `v${version}`;
const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim();

if (!token) {
  console.error("请先设置 GH_TOKEN");
  process.exit(1);
}
if (!version) {
  console.error("package.json 缺少 version");
  process.exit(1);
}

async function gh(pathname, init = {}) {
  const res = await fetch(`https://api.github.com${pathname}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { res, json, text };
}

const repoInfo = await gh(`/repos/${owner}/${repo}`);
if (!repoInfo.res.ok) {
  console.error(`读仓库失败: ${repoInfo.res.status} ${repoInfo.text}`);
  process.exit(1);
}
const branch = repoInfo.json.default_branch || "main";

const tagCheck = await gh(`/repos/${owner}/${repo}/git/ref/tags/${tag}`);
if (tagCheck.res.ok) {
  console.log(`tag 已存在: ${tag}`);
  console.log("下一步: pnpm --filter @agent/desktop dist:publish");
  process.exit(0);
}

const branchRef = await gh(`/repos/${owner}/${repo}/git/ref/heads/${branch}`);
if (!branchRef.res.ok) {
  console.error(
    `读分支 ${branch} 失败: ${branchRef.res.status} ${branchRef.text}\n` +
      "请先运行: node apps/desktop/scripts/bootstrap-github-repo.mjs",
  );
  process.exit(1);
}
const sha = branchRef.json?.object?.sha;
if (!sha) {
  console.error("无法取得分支 SHA");
  process.exit(1);
}

const created = await gh(`/repos/${owner}/${repo}/git/refs`, {
  method: "POST",
  body: JSON.stringify({
    ref: `refs/tags/${tag}`,
    sha,
  }),
});
if (!created.res.ok) {
  console.error(`创建 tag 失败: ${created.res.status} ${created.text}`);
  process.exit(1);
}

console.log(`OK: 已创建 tag ${tag} → ${sha.slice(0, 7)} (${branch})`);
console.log("下一步: pnpm --filter @agent/desktop dist:publish");
