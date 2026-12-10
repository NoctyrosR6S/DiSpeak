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
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Update-Token");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: "10mb" }));
const updatesDir = process.env.DATA_DIR ? path.join(process.env.DATA_DIR, "updates") : path.join(__dirname, "updates");
fs.mkdirSync(updatesDir, { recursive: true });
app.get("/updates/health", (_req, res) => {
  const manifestPath = path.join(updatesDir, "latest.yml");
  if (!fs.existsSync(manifestPath)) return res.status(503).json({ ok: false, error: "Aucune mise à jour publiée." });
  const manifest = fs.readFileSync(manifestPath, "utf8");
  const version = manifest.match(/^version:\s*["']?([^\r\n"']+)/m)?.[1]?.trim() || null;
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.json({ ok: true, version, manifest: "/updates/latest.yml" });
});
app.use("/updates", express.static(updatesDir, {
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    if (filePath.endsWith(".yml")) {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.setHeader("Content-Type", "text/yaml; charset=utf-8");
    } else {
      res.setHeader("Cache-Control", "public, max-age=300");
    }
  }
}));
// Publication directe des versions : aucun dépôt GitHub nécessaire après ce déploiement.
app.put("/admin/updates/:filename", express.raw({ type: "application/octet-stream", limit: "250mb" }), (req, res) => {
  const expected = process.env.UPDATE_PUBLISH_TOKEN || "";
  const supplied = String(req.headers["x-update-token"] || "");
  const allowed = req.params.filename === "latest.yml" || req.params.filename === "DiSpeak Setup.exe" || /^[A-Za-z0-9 ._-]+\.blockmap$/.test(req.params.filename);
  const suppliedBuffer = Buffer.from(supplied); const expectedBuffer = Buffer.from(expected);
  if (!expected || suppliedBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(suppliedBuffer, expectedBuffer)) return res.status(403).json({ error: "Jeton de publication invalide." });
  if (!allowed) return res.status(400).json({ error: "Nom de fichier non autorisé." });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: "Fichier vide." });
  fs.mkdirSync(updatesDir, { recursive: true });
  const target = path.join(updatesDir, path.basename(req.params.filename));
  const temp = target + ".uploading"; fs.writeFileSync(temp, req.body); fs.renameSync(temp, target);
  res.json({ ok: true, filename: path.basename(target), bytes: req.body.length });
});
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN || "*", methods: ["GET", "POST"] },
  pingInterval: 25000, pingTimeout: 20000, maxHttpBufferSize: 12e6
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
const OWNER_USER_ID = process.env.OWNER_USER_ID || "";
const safeUser = (user, includePrivate = false) => ({ id: user.id, email: includePrivate ? user.email : undefined, username: user.username, avatar: user.avatar || null,
  bio: user.bio || "", banner: user.banner || null, bannerAnimated: !!user.bannerAnimated,
  usernameColor: user.usernameColor || "#b49aff", usernameFont: user.usernameFont || "default", usernameNeon: !!user.usernameNeon,
  theme: user.theme || { accent: "#9271f5", background: "#17191f" }, sounds: includePrivate ? (user.sounds || []) : (user.sounds || []).map(({id,name}) => ({id,name})),
  badge: user.id === OWNER_USER_ID && user.badgeYunktis ? "Yunktis" : null, canManageBadge: !!OWNER_USER_ID && user.id === OWNER_USER_ID
});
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
function validImage(value, max = 1_500_000) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || !/^data:image\/(png|jpeg|webp|gif);base64,/.test(value) || value.length > max) return undefined;
  return value;
}
function validAvatar(value) { return validImage(value, 1_500_000); }
function cleanText(value, max) { return String(value || "").replace(/[<>\u0000-\u001f]/g, "").trim().slice(0, max); }
function findUser(id) { return db.users.find(u => u.id === id); }
function areFriends(a, b) { return (a.friends || []).includes(b) && (b.friends || []).includes(a); }
function validSoundList(value) {
  if (!Array.isArray(value) || value.length > 8) return undefined;
  const out = [];
  for (const item of value) {
    if (!item || typeof item.name !== "string" || typeof item.data !== "string" || !/^data:audio\/(mpeg|ogg|wav|wave|x-wav|webm|mp4|aac|flac);base64,/.test(item.data) || item.data.length > 750_000) return undefined;
    out.push({ id: String(item.id || crypto.randomUUID()).slice(0, 64), name: cleanText(item.name, 24), data: item.data });
  }
  return out;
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
    return socket ? { id, name: socket.data.user.username, avatar: socket.data.user.avatar || null, profile: { bio: socket.data.user.bio, usernameColor: socket.data.user.usernameColor, usernameFont: socket.data.user.usernameFont, usernameNeon: socket.data.user.usernameNeon, badge: socket.data.user.badge } } : null;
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
app.get("/health", (_req, res) => res.json({ ok: true, service: "DiSpeak", version: 6 }));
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
  if (db.users.some(u => u.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: "Ce pseudo est déjà utilisé." });
  const credentials = hashPassword(password);
  const user = { id: crypto.randomUUID(), email, username, avatar, bio: "", banner: null, friends: [], friendRequests: [], messages: {}, sounds: [], usernameColor: "#b49aff", usernameFont: "default", usernameNeon: false, theme: { accent: "#9271f5", background: "#17191f" }, badgeYunktis: false, ...credentials, createdAt: new Date().toISOString() };
  db.users.push(user); saveDb();
  res.status(201).json({ token: makeToken(user.id), user: safeUser(user, true) });
});
app.post("/api/login", (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const user = db.users.find(u => u.email === email);
  if (!user) return res.status(401).json({ error: "Adresse e-mail ou mot de passe incorrect." });
  const test = crypto.scryptSync(password, user.salt, 64);
  const expected = Buffer.from(user.hash, "hex");
  if (test.length !== expected.length || !crypto.timingSafeEqual(test, expected)) return res.status(401).json({ error: "Adresse e-mail ou mot de passe incorrect." });
  res.json({ token: makeToken(user.id), user: safeUser(user, true) });
});
app.get("/api/me", auth, (req, res) => res.json({ user: safeUser(req.user, true) }));
app.post("/api/logout", auth, (req, res) => {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  sessions.delete(token); res.json({ ok: true });
});
app.get("/api/users/search", auth, (req, res) => {
  const q = cleanText(req.query.q, 24).toLowerCase();
  if (q.length < 2) return res.json({ users: [] });
  const users = db.users.filter(u => u.id !== req.user.id && u.username.toLowerCase().includes(q)).slice(0, 12).map(user => safeUser(user));
  res.json({ users });
});
app.get("/api/friends", auth, (req, res) => {
  const friends = (req.user.friends || []).map(findUser).filter(Boolean).map(user => safeUser(user));
  const incoming = (req.user.friendRequests || []).map(findUser).filter(Boolean).map(user => safeUser(user));
  res.json({ friends, incoming });
});
app.post("/api/friends/request", auth, (req, res) => {
  const requested = cleanText(req.body.username, 24).toLowerCase();
  const target = db.users.find(u => u.username.toLowerCase() === requested);
  if (!target || target.id === req.user.id) return res.status(404).json({ error: "Utilisateur introuvable. Vérifie le pseudo exact." });
  req.user.friends ||= []; target.friends ||= [];
  req.user.friendRequests ||= []; target.friendRequests ||= [];
  if (areFriends(req.user, target)) return res.json({ ok: true, alreadyFriends: true, message: "Vous êtes déjà amis." });

  // Si cette personne avait déjà envoyé une demande, le clic sur Ajouter accepte directement.
  if (req.user.friendRequests.includes(target.id)) {
    req.user.friendRequests = req.user.friendRequests.filter(id => id !== target.id);
    target.friendRequests = target.friendRequests.filter(id => id !== req.user.id);
    if (!req.user.friends.includes(target.id)) req.user.friends.push(target.id);
    if (!target.friends.includes(req.user.id)) target.friends.push(req.user.id);
    saveDb();
    io.to(`user:${target.id}`).emit("friend-updated");
    io.to(`user:${req.user.id}`).emit("friend-updated");
    return res.json({ ok: true, accepted: true, message: `${target.username} a été ajouté à tes amis.` });
  }
  if (target.friendRequests.includes(req.user.id)) {
    return res.json({ ok: true, pending: true, message: `Demande déjà envoyée à ${target.username}.` });
  }
  target.friendRequests.push(req.user.id);
  saveDb();
  io.to(`user:${target.id}`).emit("friend-updated");
  io.to(`user:${req.user.id}`).emit("friend-updated");
  res.status(201).json({ ok: true, pending: true, message: `Demande envoyée à ${target.username}.` });
});
app.post("/api/friends/accept", auth, (req, res) => {
  const from = String(req.body.userId || ""); const other = findUser(from);
  if (!other || !(req.user.friendRequests || []).includes(from)) return res.status(404).json({ error: "Demande introuvable." });
  req.user.friendRequests = req.user.friendRequests.filter(id => id !== from); other.friendRequests = (other.friendRequests || []).filter(id => id !== req.user.id);
  req.user.friends ||= []; other.friends ||= []; if (!req.user.friends.includes(from)) req.user.friends.push(from); if (!other.friends.includes(req.user.id)) other.friends.push(req.user.id);
  saveDb(); io.to(`user:${from}`).emit("friend-updated"); io.to(`user:${req.user.id}`).emit("friend-updated"); res.json({ ok: true });
});
app.get("/api/messages/:id", auth, (req, res) => {
  const other = findUser(req.params.id); if (!other || !areFriends(req.user, other)) return res.status(403).json({ error: "Ajoute cette personne avant de discuter." });
  const key = other.id; res.json({ messages: (req.user.messages?.[key] || []).slice(-200) });
});
app.post("/api/messages/:id", auth, (req, res) => {
  const other = findUser(req.params.id); if (!other || !areFriends(req.user, other)) return res.status(403).json({ error: "Ajoute cette personne avant de discuter." });
  const body = cleanText(req.body.text, 1500); if (!body) return res.status(400).json({ error: "Message vide." });
  const item = { id: crypto.randomUUID(), from: req.user.id, text: body, at: new Date().toISOString() };
  req.user.messages ||= {}; other.messages ||= {}; req.user.messages[other.id] ||= []; other.messages[req.user.id] ||= [];
  req.user.messages[other.id].push(item); other.messages[req.user.id].push(item);
  req.user.messages[other.id] = req.user.messages[other.id].slice(-200); other.messages[req.user.id] = other.messages[req.user.id].slice(-200);
  saveDb(); io.to(`user:${other.id}`).emit("dm-new", { from: req.user.id, message: item }); res.status(201).json({ message: item });
});
app.post("/api/profile/soundboard", auth, (req, res) => {
  const sounds = validSoundList(req.body.sounds); if (!sounds) return res.status(400).json({ error: "8 sons maximum, 700 Ko par son, formats audio compatibles." });
  req.user.sounds = sounds; saveDb(); res.json({ user: safeUser(req.user, true) });
});

app.patch("/api/profile", auth, (req, res) => {
  if (req.body.username !== undefined) {
    const username = cleanUsername(req.body.username);
    if (username.length < 2) return res.status(400).json({ error: "Pseudo trop court." });
    if (db.users.some(u => u.id !== req.user.id && u.username.toLowerCase() === username.toLowerCase())) return res.status(409).json({ error: "Ce pseudo est déjà utilisé." });
    req.user.username = username;
  }
  if (req.body.avatar !== undefined) { const avatar = validAvatar(req.body.avatar); if (avatar === undefined) return res.status(400).json({ error: "Photo invalide (PNG/JPG/WEBP/GIF, 1,5 Mo max)." }); req.user.avatar = avatar; }
  if (req.body.banner !== undefined) { const banner = validImage(req.body.banner, 2_500_000); if (banner === undefined) return res.status(400).json({ error: "Bannière invalide (2,5 Mo max)." }); req.user.banner = banner; }
  if (req.body.bio !== undefined) req.user.bio = cleanText(req.body.bio, 190);
  if (req.body.bannerAnimated !== undefined) req.user.bannerAnimated = !!req.body.bannerAnimated;
  if (req.body.usernameColor !== undefined && /^#[0-9a-f]{6}$/i.test(req.body.usernameColor)) req.user.usernameColor = req.body.usernameColor;
  if (req.body.usernameFont !== undefined && ["default", "serif", "mono", "rounded"].includes(req.body.usernameFont)) req.user.usernameFont = req.body.usernameFont;
  if (req.body.usernameNeon !== undefined) req.user.usernameNeon = !!req.body.usernameNeon;
  if (req.body.theme !== undefined) {
    const accent = req.body.theme?.accent, background = req.body.theme?.background;
    if (!/^#[0-9a-f]{6}$/i.test(accent || "") || !/^#[0-9a-f]{6}$/i.test(background || "")) return res.status(400).json({ error: "Couleurs de thème invalides." });
    req.user.theme = { accent, background };
  }
  if (req.body.badgeYunktis !== undefined) {
    if (req.user.id !== OWNER_USER_ID || !OWNER_USER_ID) return res.status(403).json({ error: "Seul le propriétaire de DiSpeak peut gérer le badge Yunktis." });
    req.user.badgeYunktis = !!req.body.badgeYunktis;
  }
  saveDb();
  const updated = safeUser(req.user, true);
  const publicProfile = safeUser(req.user, false);
  const liveProfile = { id: publicProfile.id, username: publicProfile.username, avatar: publicProfile.avatar, bio: publicProfile.bio, usernameColor: publicProfile.usernameColor, usernameFont: publicProfile.usernameFont, usernameNeon: publicProfile.usernameNeon, badge: publicProfile.badge };
  for (const socket of io.sockets.sockets.values()) {
    if (socket.data.user?.id !== req.user.id) continue;
    socket.data.user = publicProfile;
    if (socket.data.room) io.to(socket.data.room).emit("members", publicMembers(socket.data.room));
  }
  io.emit("user-profile-updated", { ...liveProfile, theme: publicProfile.theme, banner: publicProfile.banner, bannerAnimated: publicProfile.bannerAnimated });
  res.json({ user: updated });
});

io.use((socket, next) => {
  const user = getUserFromToken(socket.handshake.auth?.token);
  if (!user) return next(new Error("AUTH_REQUIRED"));
  socket.data.user = safeUser(user); next();
});
io.on("connection", socket => {
  socket.join(`user:${socket.data.user.id}`);
  socket.on("soundboard-play", ({ soundId } = {}) => {
    const user = findUser(socket.data.user.id); const sound = (user?.sounds || []).find(item => item.id === soundId);
    if (!sound || !socket.data.room) return;
    socket.to(socket.data.room).emit("soundboard-play", { from: user.id, username: user.username, sound });
  });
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
  socket.on("signal", ({ to, description, candidate, videoKinds } = {}) => {
    const room = socket.data.room;
    if (!room || !to || !rooms.get(room)?.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, description, candidate, videoKinds });
  });
  socket.on("leave-room", () => leaveRoom(socket));
  socket.on("disconnect", () => leaveRoom(socket));
});
const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`DiSpeak server listening on ${port}; data: ${dbPath}`));
