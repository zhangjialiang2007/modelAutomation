#!/usr/bin/env node
/**
 * Upload already-built NSIS artifacts to GitHub Release (skip full rebuild).
 *
 *   $env:GH_TOKEN="..."
 *   node apps/desktop/scripts/ensure-github-tag.mjs
 *   node apps/desktop/scripts/publish-existing-release.mjs
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.join(__dirname, "..");
const pkg = JSON.parse(
  fs.readFileSync(path.join(desktopRoot, "package.json"), "utf8"),
);
const publish = pkg.build?.publish || {};
const owner = publish.owner || "Zkxoff";
const repo = publish.repo || "AgentModelZK";
const version = String(pkg.version || "").trim();
const tag = `v${version}`;
const token = (process.env.GH_TOKEN || process.env.GITHUB_TOKEN || "").trim();
const releaseDir = path.join(desktopRoot, "release");

if (!token) {
  console.error("请先设置 GH_TOKEN");
  process.exit(1);
}

const assets = [
  `TModel-Setup-${version}.exe`,
  `TModel-Setup-${version}.exe.blockmap`,
  "latest.yml",
].map((name) => path.join(releaseDir, name));

for (const file of assets.slice(0, 2)) {
  if (!fs.existsSync(file)) {
    console.error(`缺少产物: ${file}\n请先成功跑一遍 dist`);
    process.exit(1);
  }
}

async function gh(pathname, init = {}) {
  const res = await fetch(`https://api.github.com${pathname}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body && !(init.body instanceof Buffer)
        ? { "Content-Type": "application/json" }
        : {}),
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

function writeLatestYml() {
  const exe = path.join(releaseDir, `TModel-Setup-${version}.exe`);
  const blockmap = `${exe}.blockmap`;
  const st = fs.statSync(exe);
  const sha512 = crypto
    .createHash("sha512")
    .update(fs.readFileSync(exe))
    .digest("base64");
  const releaseDate = new Date().toISOString();
  const yml = [
    `version: ${version}`,
    "files:",
    `  - url: TModel-Setup-${version}.exe`,
    `    sha512: ${sha512}`,
    `    size: ${st.size}`,
    `path: TModel-Setup-${version}.exe`,
    `sha512: ${sha512}`,
    `releaseDate: '${releaseDate}'`,
    "",
  ].join("\n");
  const out = path.join(releaseDir, "latest.yml");
  fs.writeFileSync(out, yml, "utf8");
  if (!fs.existsSync(blockmap)) {
    console.warn(`警告: 缺少 ${path.basename(blockmap)}，差分更新可能不可用`);
  }
  return out;
}

const latestPath = writeLatestYml();

let release = null;
const existing = await gh(
  `/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`,
);
if (existing.res.ok) {
  release = existing.json;
  console.log(`使用已有 Release: ${tag} (id=${release.id})`);
} else {
  const created = await gh(`/repos/${owner}/${repo}/releases`, {
    method: "POST",
    body: JSON.stringify({
      tag_name: tag,
      name: `TModel ${version}`,
      body: `TModel desktop ${version}`,
      draft: false,
      prerelease: false,
    }),
  });
  if (!created.res.ok) {
    console.error(`创建 Release 失败: ${created.res.status} ${created.text}`);
    process.exit(1);
  }
  release = created.json;
  console.log(`已创建 Release: ${tag} (id=${release.id})`);
}

const uploadUrlBase = String(release.upload_url || "").replace(
  /\{[^}]+\}$/,
  "",
);
if (!uploadUrlBase) {
  console.error("Release 无 upload_url");
  process.exit(1);
}

const existingAssets = Array.isArray(release.assets) ? release.assets : [];
const toUpload = [
  path.join(releaseDir, `TModel-Setup-${version}.exe`),
  path.join(releaseDir, `TModel-Setup-${version}.exe.blockmap`),
  latestPath,
];

for (const file of toUpload) {
  if (!fs.existsSync(file)) continue;
  const name = path.basename(file);
  const old = existingAssets.find((a) => a.name === name);
  if (old?.id) {
    console.log(`删除旧资产 ${name}…`);
    await gh(`/repos/${owner}/${repo}/releases/assets/${old.id}`, {
      method: "DELETE",
    });
  }
  console.log(`上传 ${name}…`);
  const buf = fs.readFileSync(file);
  const url = `${uploadUrlBase}?name=${encodeURIComponent(name)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/octet-stream",
      "Content-Length": String(buf.length),
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: buf,
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`上传失败 ${name}: ${res.status} ${text}`);
    process.exit(1);
  }
  console.log(`OK ${name}`);
}

console.log(
  `完成: https://github.com/${owner}/${repo}/releases/tag/${encodeURIComponent(tag)}`,
);
