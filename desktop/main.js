const { app, BrowserWindow, desktopCapturer, ipcMain, session } = require("electron");
const path = require("path");

function createWindow() {
  const win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 900, minHeight: 620,
    backgroundColor: "#202225",
    title: "DiSpeak",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  win.loadFile(path.join(__dirname, "src", "index.html"));
}
app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 } });
      if (!sources.length) return callback({});
      // The app lets the user choose a source in its own picker via IPC.
      const selectedId = await new Promise(resolve => {
        ipcMain.once("share-source-selected", (_event, id) => resolve(id));
        ipcMain.once("share-source-cancelled", () => resolve(null));
        const picker = BrowserWindow.getAllWindows()[0];
        if (picker) picker.webContents.send("share-sources", sources.map(s => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL() })));
      });
      const selected = sources.find(s => s.id === selectedId);
      callback(selected ? { video: selected, audio: "loopback" } : {});
    } catch (e) { console.error(e); callback({}); }
  }, { useSystemPicker: false });

  createWindow();
  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
