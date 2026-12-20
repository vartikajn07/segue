const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("segue", {
  chooseLibraryFolder: () => ipcRenderer.invoke("library:choose-folder"),
  scanLibrary: (rootPath) => ipcRenderer.invoke("library:scan", rootPath),
  removeLibraryRoot: (rootPath) => ipcRenderer.invoke("library:remove-root", rootPath),
  listLibraryRoots: () => ipcRenderer.invoke("library:list-roots"),
  listTracks: () => ipcRenderer.invoke("library:list-tracks"),
  claimPendingAnalysis: () => ipcRenderer.invoke("analysis:claim-next"),
  readTrackForAnalysis: async (id) => {
    const bytes = await ipcRenderer.invoke("analysis:read-track", id);
    return new Uint8Array(bytes).buffer;
  },
  readTrackForPlayback: async (id) => {
    const result = await ipcRenderer.invoke("playback:read-track", id);
    return { bytes: new Uint8Array(result.bytes).buffer, beatTicks: result.beatTicks };
  },
  completeTrackAnalysis: (id, result) => ipcRenderer.invoke("analysis:complete", id, result),
  failTrackAnalysis: (id) => ipcRenderer.invoke("analysis:failed", id),
  retryTrackAnalysis: (id) => ipcRenderer.invoke("analysis:retry-track", id),
  retryFailedAnalysis: () => ipcRenderer.invoke("analysis:retry-failed"),
  onLibraryChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("library:changed", listener);
    return () => ipcRenderer.removeListener("library:changed", listener);
  },
});
