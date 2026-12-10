const { app, BrowserWindow, desktopCapturer, ipcMain, session } = require("electron");
const path = require("path");

function createWindow() {
  const win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 900, minHeight: 640,
    backgroundColor: "#17191f", title: "DiSpeak", autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"), contextIsolation: true,
      nodeIntegration: false, sandbox: true
    }
  });
  win.loadFile(path.join(__dirname, "src", "index.html"));
}

app.whenReady().then(() => {
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 320, height: 180 } });
      if (!sources.length) return callback({});
      const selectedId = await new Promise(resolve => {
        const done = id => { ipcMain.removeAllListeners("share-source-selected"); ipcMain.removeAllListeners("share-source-cancelled"); resolve(id); };
        ipcMain.once("share-source-selected", (_event, id) => done(id));
        ipcMain.once("share-source-cancelled", () => done(null));
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send("share-sources", sources.map(s => ({ id: s.id, name: s.name, thumbnail: s.thumbnail.toDataURL() })));
        else done(null);
      });
      const selected = sources.find(s => s.id === selectedId);
      callback(selected ? { video: selected } : {});
    } catch (error) { console.error(error); callback({}); }
  }, { useSystemPicker: false });
  createWindow();
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
