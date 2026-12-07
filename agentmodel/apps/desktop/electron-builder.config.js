"use strict";

/**
 * electron-builder config. GitHub publish target comes from github-publish.json
 * so local `dist` still works when owner is empty.
 */
const pkg = require("./package.json");
const gh = require("./github-publish.json");

const config = { ...pkg.build };

const owner = String(gh.owner || "").trim();
const repo = String(gh.repo || "TModel").trim();
if (owner && repo) {
  config.publish = [
    {
      provider: "github",
      owner,
      repo,
      private: Boolean(gh.private),
      releaseType: "release",
    },
  ];
}

module.exports = config;
