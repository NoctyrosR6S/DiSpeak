const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
// Les formulaires Electron (file://) doivent pouvoir appeler l'API HTTPS Render.
// Le pré-vol OPTIONS est indispensable pour les requêtes JSON et Authorization.
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "2mb" }));
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || "*", methods: ["GET", "POST"] },
  pingInterval: 25000, pingTimeout: 20000, maxHttpBufferSize: 2e6
});

// Sur Render, configure un disque persistant monté sur /var/data et DATA_DIR=/var/data.
const dataDir = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(dataDir, { recursive: true });
const dbPath = path.join(dataDir, "accounts.json");
const backupDir = path.join(dataDir, "backups");
fs.mkdirSync(backupDir, { recursive: true });
let db = { users: [] };
function readDatabase(file) {
  const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!parsed || !Array.isArray(parsed.users)) throw new Error("Format de base invalide");
  return parsed;
}
try {
  if (fs.existsSync(dbPath)) db = readDatabase(dbPath);
} catch (error) {
  console.error("Base comptes illisible, recherche d'une sauvegarde :", error.message);
  const backups = fs.readdirSync(backupDir).filter(name => name.endsWith(".json")).sort().reverse();
  for (const name of backups) {
    try {
      db = readDatabase(path.join(backupDir, name));
      fs.copyFileSync(path.join(backupDir, name), dbPath);
      console.log("Base restaurée depuis la sauvegarde :", name);
      break;
    } catch (backupError) {
      console.error("Sauvegarde ignorée :", name, backupError.message);
    }
  }
}
function saveDb() {
  // Conserve les 10 dernières versions avant chaque modification.
  if (fs.existsSync(dbPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    fs.copyFileSync(dbPath, path.join(backupDir, `accounts-${stamp}.json`));
    const backups = fs.readdirSync(backupDir).filter(name => name.endsWith(".json")).sort();
    while (backups.length > 10) {
      const oldest = backups.shift();
      fs.unlinkSync(path.join(backupDir, oldest));
    }
  }
  const temp = dbPath + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(temp, dbPath);
}
const sessions = new Map();
const rooms = new Map();
const MAX_ROOM_SIZE = 6;
const CODE_RE = /^[A-Z0-9]{6}$/;
const emailOk = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const safeUser = user => ({ id: user.id, email: user.email, username: user.username, avatar: user.avatar || null });
function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return { salt, hash };
}
function makeToken(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { userId, expires: Date.now() + 30 * 24 * 60 * 60 * 1000 });
  return token;
}
function getUserFromToken(token) {
  const session = sessions.get(token);
  if (!session || session.expires < Date.now()) { if (token) sessions.delete(token); return null; }
  return db.users.find(u => u.id === session.userId) || null;
}
function auth(req, res, next) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const user = getUserFromToken(token);
  if (!user) return res.status(401).json({ error: "Session expirée. Reconnecte-toi." });
  req.user = user; next();
}
function cleanUsername(value) { return String(value || "").trim().replace(/[<>\u0000-\u001f]/g, "").slice(0, 24); }
function validAvatar(value) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^data:image\/(png|jpeg|webp);base64,/.test(value) || value.length > 1_000_000) return undefined;
  return value;
}
function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code;
  do { code = Array.from({ length: 6 }, () => chars[crypto.randomInt(chars.length)]).join(""); }
  while (rooms.has(code));
  return code;
}
function publicMembers(code) {
  const ids = rooms.get(code) || new Set();
  return [...ids].map(id => {
    const socket = io.sockets.sockets.get(id);
    return socket ? { id, name: socket.data.user.username, avatar: socket.data.user.avatar || null } : null;
  }).filter(Boolean);
}
function leaveRoom(socket) {
  const code = socket.data.room;
  if (!code) return;
  const members = rooms.get(code);
  if (members) {
    members.delete(socket.id);
    socket.to(code).emit("peer-left", { id: socket.id });
    if (!members.size) rooms.delete(code);
    else io.to(code).emit("members", publicMembers(code));
  }
  socket.leave(code); socket.data.room = null;
}
function enterRoom(socket, code, ack) {
  const members = rooms.get(code) || new Set();
  if (members.size >= MAX_ROOM_SIZE) return ack({ ok: false, error: `Salon complet (maximum ${MAX_ROOM_SIZE} personnes).` });
  leaveRoom(socket);
  members.add(socket.id); rooms.set(code, members); socket.data.room = code; socket.join(code);
  const peers = publicMembers(code).filter(member => member.id !== socket.id);
  ack({ ok: true, roomCode: code, selfId: socket.id, peers, maxRoomSize: MAX_ROOM_SIZE });
  socket.to(code).emit("peer-joined", { id: socket.id });
  io.to(code).emit("members", publicMembers(code));
}

app.get("/", (_req, res) => res.status(200).send("DiSpeak server is online."));
app.get("/health", (_req, res) => res.json({ ok: true, service: "DiSpeak", version: 2 }));
app.post("/api/register", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const username = cleanUsername(req.body.username);
  const password = String(req.body.password || "");
  const avatar = validAvatar(req.body.avatar);
  if (!emailOk(email)) return res.status(400).json({ error: "Adresse e-mail invalide." });
  if (username.length < 2) return res.status(400).json({ error: "Le pseudo doit contenir au moins 2 caractères." });
  if (password.length < 8 || password.length > 128) return res.status(400).json({ error: "Le mot de passe doit contenir entre 8 et 128 caractères." });
  if (avatar === undefined) return res.status(400).json({ error: "Image invalide ou trop volumineuse (1 Mo maximum)." });
  if (db.users.some(u => u.email === email)) return res.status(409).json({ error: "Cette adresse e-mail possède déjà un compte." });
  const credentials = hashPassword(password);
  const user = { id: crypto.randomUUID(), email, username, avatar, ...credentials, createdAt: new Date().toISOString() };
  db.users.push(user); saveDb();
  res.status(201).json({ token: makeToken(user.id), user: safeUser(user) });
});
app.post("/api/login", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const user = db.users.find(u => u.email === email);
  if (!user) return res.status(401).json({ error: "Adresse e-mail ou mot de passe incorrect." });
  const test = crypto.scryptSync(password, user.salt, 64);
  const expected = Buffer.from(user.hash, "hex");
  if (test.length !== expected.length || !crypto.timingSafeEqual(test, expected)) return res.status(401).json({ error: "Adresse e-mail ou mot de passe incorrect." });
  res.json({ token: makeToken(user.id), user: safeUser(user) });
});
app.get("/api/me", auth, (req, res) => res.json({ user: safeUser(req.user) }));
app.post("/api/logout", auth, (req, res) => {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  sessions.delete(token); res.json({ ok: true });
});
app.patch("/api/profile", auth, (req, res) => {
  if (req.body.username !== undefined) {
    const username = cleanUsername(req.body.username);
    if (username.length < 2) return res.status(400).json({ error: "Pseudo trop court." });
    req.user.username = username;
  }
  if (req.body.avatar !== undefined) {
    const avatar = validAvatar(req.body.avatar);
    if (avatar === undefined) return res.status(400).json({ error: "Image invalide ou trop volumineuse." });
    req.user.avatar = avatar;
  }
  saveDb(); res.json({ user: safeUser(req.user) });
});

io.use((socket, next) => {
  const user = getUserFromToken(socket.handshake.auth?.token);
  if (!user) return next(new Error("AUTH_REQUIRED"));
  socket.data.user = safeUser(user); next();
});
io.on("connection", socket => {
  socket.on("create-room", (_data, ack = () => {}) => {
    leaveRoom(socket);
    const code = makeCode();
    enterRoom(socket, code, ack);
  });
  socket.on("join-room", ({ roomCode } = {}, ack = () => {}) => {
    const code = String(roomCode || "").toUpperCase().trim();
    if (!CODE_RE.test(code)) return ack({ ok: false, error: "Code invalide : 6 lettres ou chiffres requis." });
    if (!rooms.has(code)) return ack({ ok: false, error: "Ce salon n'existe pas ou a été fermé." });
    enterRoom(socket, code, ack);
  });
  socket.on("signal", ({ to, description, candidate } = {}) => {
    const room = socket.data.room;
    if (!room || !to || !rooms.get(room)?.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, description, candidate });
  });
  socket.on("leave-room", () => leaveRoom(socket));
  socket.on("disconnect", () => leaveRoom(socket));
});
const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`DiSpeak server listening on ${port}; data: ${dbPath}`));
