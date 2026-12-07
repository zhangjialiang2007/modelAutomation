"use strict";

const path = require("node:path");
const { app, dialog, BrowserWindow, ipcMain } = require("electron");
const { autoUpdater, CancellationToken } = require("electron-updater");

/** @type {BrowserWindow | null} */
let progressWin = null;
/** @type {CancellationToken | null} */
let downloadToken = null;
let lastPct = -1;
let userCancelled = false;
let cancelIpcBound = false;

function closeProgress() {
  if (progressWin && !progressWin.isDestroyed()) {
    progressWin.removeAllListeners("close");
    progressWin.close();
  }
  progressWin = null;
  lastPct = -1;
}

function cancelDownload(log) {
  if (userCancelled) return;
  userCancelled = true;
  log("updater", "user cancelled download");
  try {
    downloadToken?.cancel();
  } catch {
    /* ignore */
  }
  closeProgress();
}

function openProgress(version, log) {
  closeProgress();
  userCancelled = false;
  progressWin = new BrowserWindow({
    width: 420,
    height: 200,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    title: "TModel 更新",
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  void progressWin.loadFile(path.join(__dirname, "..", "update-progress.html"), {
    query: { v: String(version || "") },
  });
  progressWin.once("ready-to-show", () => progressWin?.show());
  progressWin.on("close", (e) => {
    // Closing the window also cancels an in-flight download.
    if (!userCancelled && downloadToken && !downloadToken.cancelled) {
      e.preventDefault();
      cancelDownload(log);
    }
  });
  progressWin.on("closed", () => {
    progressWin = null;
  });
}

function setProgress(progress) {
  if (!progressWin || progressWin.isDestroyed()) return;
  const pct = Math.round(progress.percent || 0);
  if (pct === lastPct && pct !== 0 && pct !== 100) return;
  lastPct = pct;
  progressWin.webContents
    .executeJavaScript(
      `window.skillUpdateProgress && window.skillUpdateProgress(${JSON.stringify(
        {
          percent: progress.percent || 0,
          transferred: progress.transferred || 0,
          total: progress.total || 0,
          bytesPerSecond: progress.bytesPerSecond || 0,
        },
      )})`,
    )
    .catch(() => undefined);
}

function isCancelError(err) {
  const msg = err instanceof Error ? err.message : String(err);
  return /cancel/i.test(msg);
}

/**
 * Check GitHub Releases after the window is up.
 * Dev (`electron .`) skips this — updates only run in a packaged build.
 */
function setupAutoUpdate(log) {
  if (!app.isPackaged) {
    log("updater: skip (not packaged)");
    return;
  }

  if (!cancelIpcBound) {
    cancelIpcBound = true;
    ipcMain.on("skillagent:cancel-update", () => {
      cancelDownload(log);
    });
  }

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = {
    info: (...a) => log("updater", ...a),
    warn: (...a) => log("updater warn", ...a),
    error: (...a) => log("updater error", ...a),
  };

  autoUpdater.on("update-available", (info) => {
    const ver = info?.version || "";
    dialog
      .showMessageBox({
        type: "info",
        title: "TModel",
        message: `发现新版本 ${ver}`,
        detail:
          "可从 GitHub Releases 下载安装。当前项目与模型 Key 在本机，不会被覆盖。\n点击「下载并安装」后会显示下载进度，可随时取消。",
        buttons: ["下载并安装", "稍后"],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) {
          openProgress(ver, log);
          downloadToken = new CancellationToken();
          userCancelled = false;
          void autoUpdater.downloadUpdate(downloadToken).catch((err) => {
            closeProgress();
            downloadToken = null;
            if (userCancelled || isCancelError(err)) {
              log("updater", "download cancelled");
              return;
            }
            dialog.showErrorBox(
              "更新下载失败",
              err instanceof Error ? err.message : String(err),
            );
          });
        }
      })
      .catch((err) => log("updater dialog", String(err)));
  });

  autoUpdater.on("download-progress", (progress) => {
    if (userCancelled) return;
    log(
      "updater progress",
      `${Math.round(progress.percent || 0)}%`,
      `${Math.round((progress.bytesPerSecond || 0) / 1024)} KB/s`,
    );
    setProgress(progress);
  });

  autoUpdater.on("update-cancelled", () => {
    log("updater", "update-cancelled");
    userCancelled = true;
    downloadToken = null;
    closeProgress();
  });

  autoUpdater.on("update-downloaded", (info) => {
    downloadToken = null;
    if (userCancelled) return;
    closeProgress();
    const ver = info?.version || "";
    dialog
      .showMessageBox({
        type: "info",
        title: "TModel",
        message: `版本 ${ver} 已下载完成`,
        detail: "重启后完成安装。",
        buttons: ["立即重启", "稍后"],
        defaultId: 0,
        cancelId: 1,
      })
      .then(({ response }) => {
        if (response === 0) {
          autoUpdater.quitAndInstall(false, true);
        }
      })
      .catch((err) => log("updater install dialog", String(err)));
  });

  autoUpdater.on("error", (err) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (userCancelled || isCancelError(err)) {
      log("updater", "ignored error after cancel", msg);
      closeProgress();
      downloadToken = null;
      return;
    }
    closeProgress();
    downloadToken = null;
    log("updater error", msg);
    dialog.showErrorBox("自动更新出错", msg);
  });

  autoUpdater.checkForUpdates().catch((err) => {
    log("updater check failed", err instanceof Error ? err.message : String(err));
  });
}

module.exports = { setupAutoUpdate };
