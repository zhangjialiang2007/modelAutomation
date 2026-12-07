"use strict";

// Reserved for future native bridges (safeStorage, openPath, etc.)
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("skillAgentDesktop", {
  isDesktop: true,
  cancelUpdate: () => {
    ipcRenderer.send("skillagent:cancel-update");
  },
});
