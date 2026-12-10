const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
app.get("/", (_req, res) => res.status(200).send("DiSpeak signaling server is online."));
app.get("/health", (_req, res) => res.json({ ok: true, service: "DiSpeak" }));

const server = http.createServer(app);
const allowedOrigin = process.env.CLIENT_ORIGIN || "*";
const io = new Server(server, {
  cors: { origin: allowedOrigin === "*" ? "*" : allowedOrigin, methods: ["GET", "POST"] },
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});

const MAX_ROOM_SIZE = 6;
const NAME_MAX = 24;
const CODE_RE = /^[A-Z0-9]{5,8}$/;
const roomMembers = new Map();

function cleanName(value) {
  return String(value || "Invité").replace(/[<>]/g, "").trim().slice(0, NAME_MAX) || "Invité";
}
function publicMembers(room) {
  const ids = roomMembers.get(room) || new Set();
  return [...ids].map(id => {
    const s = io.sockets.sockets.get(id);
    return s ? { id, name: s.data.name || "Invité" } : null;
  }).filter(Boolean);
}
function leaveRoom(socket) {
  const room = socket.data.room;
  if (!room) return;
  const members = roomMembers.get(room);
  if (members) {
    members.delete(socket.id);
    socket.to(room).emit("peer-left", { id: socket.id });
    if (members.size === 0) roomMembers.delete(room);
    else io.to(room).emit("members", publicMembers(room));
  }
  socket.leave(room);
  socket.data.room = null;
}

io.on("connection", socket => {
  socket.on("join-room", ({ roomCode, name } = {}, ack = () => {}) => {
    const room = String(roomCode || "").toUpperCase().trim();
    if (!CODE_RE.test(room)) return ack({ ok: false, error: "Code de salon invalide (5 à 8 lettres/chiffres)." });
    leaveRoom(socket);
    const members = roomMembers.get(room) || new Set();
    if (members.size >= MAX_ROOM_SIZE) return ack({ ok: false, error: `Salon complet (maximum ${MAX_ROOM_SIZE} personnes).` });
    socket.data.name = cleanName(name);
    socket.data.room = room;
    members.add(socket.id);
    roomMembers.set(room, members);
    socket.join(room);
    const existing = publicMembers(room).filter(p => p.id !== socket.id);
    ack({ ok: true, roomCode: room, selfId: socket.id, peers: existing, maxRoomSize: MAX_ROOM_SIZE });
    socket.to(room).emit("peer-joined", { id: socket.id, name: socket.data.name });
    io.to(room).emit("members", publicMembers(room));
  });

  socket.on("signal", ({ to, description, candidate } = {}) => {
    const room = socket.data.room;
    if (!room || !to || !roomMembers.get(room)?.has(to)) return;
    io.to(to).emit("signal", { from: socket.id, description, candidate });
  });

  socket.on("disconnect", () => leaveRoom(socket));
  socket.on("leave-room", () => leaveRoom(socket));
});

const port = process.env.PORT || 3000;
server.listen(port, "0.0.0.0", () => console.log(`DiSpeak signaling server listening on ${port}`));
