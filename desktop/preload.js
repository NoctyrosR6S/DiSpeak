const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("diSpeak", {
  onShareSources: callback => ipcRenderer.on("share-sources", (_event, sources) => callback(sources)),
  chooseShareSource: id => ipcRenderer.send("share-source-selected", id),
  cancelShareSource: () => ipcRenderer.send("share-source-cancelled")
});
