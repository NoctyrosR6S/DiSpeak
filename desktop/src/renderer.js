import { io } from "../node_modules/socket.io-client/build/esm/index.js";
const $ = id => document.getElementById(id);
const state = {
  token: localStorage.getItem("dispeak_token") || "", user: null, socket: null,
  room: null, selfId: null, localStream: null, peers: new Map(), members: [],
  micOn: true, deafened: false, screenStream: null, screenTrack: null,
  avatarData: null, pendingCandidates: new Map()
};
const config = window.DISPEAK_CONFIG;
const initials = name => (name || "?").trim().slice(0, 2).toUpperCase();
const validConfig = () => config?.serverUrl && !config.serverUrl.includes("YOUR-SERVER-HOST");
function message(id, text, error = false) { const el = $(id); el.textContent = text || ""; el.classList.toggle("error", !!error); }
function toast(text) { const el = $("toast"); el.textContent = text; el.classList.add("show"); setTimeout(() => el.classList.remove("show"), 2400); }
function setAvatar(el, user) {
  el.textContent = user?.avatar ? "" : initials(user?.username);
  el.style.backgroundImage = user?.avatar ? `url("${user.avatar}")` : "";
}
function showAuth(tab = "login") {
  $("auth-view").classList.remove("hidden"); $("home-view").classList.add("hidden"); $("call-view").classList.add("hidden");
  const register = tab === "register";
  $("login-form").classList.toggle("hidden", register); $("register-form").classList.toggle("hidden", !register);
  $("login-tab").classList.toggle("active", !register); $("register-tab").classList.toggle("active", register);
  message("auth-message", "");
}
function showHome() {
  $("auth-view").classList.add("hidden"); $("home-view").classList.remove("hidden"); $("call-view").classList.add("hidden");
  $("welcome-name").textContent = state.user.username; $("profile-name").textContent = state.user.username;
  $("profile-email").textContent = state.user.email; setAvatar($("profile-avatar"), state.user);
  $("top-state").textContent = "Connecté"; message("home-status", "");
}
async function api(path, options = {}) {
  if (!validConfig()) throw new Error("Adresse du serveur absente dans src/config.js.");
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  const response = await fetch(config.serverUrl.replace(/\/$/, "") + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erreur serveur (${response.status}).`);
  return data;
}
async function authenticate(data) {
  state.token = data.token; state.user = data.user; localStorage.setItem("dispeak_token", state.token); showHome();
}
$("login-tab").onclick = () => showAuth("login");
$("register-tab").onclick = () => showAuth("register");
$("login-form").addEventListener("submit", async event => {
  event.preventDefault(); message("auth-message", "Connexion…");
  try { const data = await api("/api/login", { method: "POST", body: JSON.stringify({ email: $("login-email").value, password: $("login-password").value }) }); await authenticate(data); }
  catch (error) { message("auth-message", error.message, true); }
});
$("register-form").addEventListener("submit", async event => {
  event.preventDefault(); message("auth-message", "Création du compte…");
  try {
    const data = await api("/api/register", { method: "POST", body: JSON.stringify({ email: $("register-email").value, password: $("register-password").value, username: $("register-username").value, avatar: state.avatarData }) });
    await authenticate(data); toast("Compte créé ! Bienvenue sur DiSpeak.");
  } catch (error) { message("auth-message", error.message, true); }
});
$("avatar-file").addEventListener("change", () => {
  const file = $("avatar-file").files?.[0]; if (!file) return;
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) return message("auth-message", "Choisis une image PNG, JPG ou WEBP.", true);
  if (file.size > 700 * 1024) return message("auth-message", "Image trop lourde. Maximum 700 Ko.", true);
  const reader = new FileReader(); reader.onload = () => { state.avatarData = reader.result; $("avatar-preview").style.backgroundImage = `url("${reader.result}")`; $("avatar-preview").textContent = ""; message("auth-message", "Photo ajoutée."); }; reader.readAsDataURL(file);
});
$("remove-avatar").onclick = () => { state.avatarData = null; $("avatar-file").value = ""; $("avatar-preview").style.backgroundImage = ""; $("avatar-preview").textContent = "?"; };
$("logout-btn").onclick = async () => { try { await api("/api/logout", { method: "POST" }); } catch {} await fullDisconnect(); state.token = ""; state.user = null; localStorage.removeItem("dispeak_token"); $("top-state").textContent = "Non connecté"; showAuth("login"); };

function connectSocket() {
  if (!validConfig()) throw new Error("Configure l'adresse du serveur dans src/config.js.");
  if (state.socket?.connected) return Promise.resolve(state.socket);
  if (state.socket) { state.socket.disconnect(); state.socket = null; }
  return new Promise((resolve, reject) => {
    const socket = io(config.serverUrl, { auth: { token: state.token }, transports: ["websocket", "polling"], timeout: 15000, reconnection: true });
    state.socket = socket;
    const timer = setTimeout(() => { socket.disconnect(); reject(new Error("Le serveur ne répond pas. Vérifie que Render indique Live.")); }, 16000);
    socket.once("connect", () => { clearTimeout(timer); socket.on("signal", handleSignal); socket.on("members", members => { state.members = members; renderMembers(); }); socket.on("peer-left", ({ id }) => { closePeer(id); renderMembers(); }); resolve(socket); });
    socket.once("connect_error", error => { clearTimeout(timer); reject(new Error(error.message === "AUTH_REQUIRED" ? "Reconnecte-toi à ton compte." : "Connexion au serveur impossible : " + error.message)); });
  });
}
async function getLocalStream() {
  if (state.localStream) return state.localStream;
  state.localStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
  return state.localStream;
}
function makePeer(peerId) {
  if (state.peers.has(peerId)) return state.peers.get(peerId);
  const pc = new RTCPeerConnection({ iceServers: config.iceServers || [] });
  const entry = { pc, audioEl: null, screen: null };
  state.peers.set(peerId, entry);
  state.localStream?.getAudioTracks().forEach(track => pc.addTrack(track, state.localStream));
  if (state.screenTrack && state.screenStream) pc.addTrack(state.screenTrack, state.screenStream);
  pc.onicecandidate = event => { if (event.candidate) state.socket?.emit("signal", { to: peerId, candidate: event.candidate }); };
  pc.ontrack = event => {
    if (event.track.kind === "audio") {
      if (!entry.audioEl) { entry.audioEl = document.createElement("audio"); entry.audioEl.autoplay = true; entry.audioEl.playsInline = true; document.body.appendChild(entry.audioEl); }
      entry.audioEl.srcObject = event.streams[0] || new MediaStream([event.track]); entry.audioEl.muted = state.deafened; entry.audioEl.play().catch(() => {});
    } else if (event.track.kind === "video") {
      const video = document.createElement("video"); video.autoplay = true; video.playsInline = true; video.srcObject = event.streams[0] || new MediaStream([event.track]); video.className = "remote-screen";
      $("screen-area").classList.remove("hidden"); $("screen-area").appendChild(video); entry.screen = video;
      event.track.onended = () => { video.remove(); if (!$ ("screen-area").querySelector("video")) $("screen-area").classList.add("hidden"); };
    }
  };
  pc.onconnectionstatechange = () => { if (pc.connectionState === "failed") toast("Connexion directe impossible. Un serveur TURN peut être nécessaire sur certains réseaux."); };
  return entry;
}
async function initiatePeer(peerId) {
  const entry = makePeer(peerId); const offer = await entry.pc.createOffer(); await entry.pc.setLocalDescription(offer);
  state.socket.emit("signal", { to: peerId, description: entry.pc.localDescription });
}
async function handleSignal({ from, description, candidate }) {
  if (!state.room || from === state.selfId) return;
  const entry = makePeer(from);
  try {
    if (description) {
      await entry.pc.setRemoteDescription(description);
      if (description.type === "offer") { const answer = await entry.pc.createAnswer(); await entry.pc.setLocalDescription(answer); state.socket.emit("signal", { to: from, description: entry.pc.localDescription }); }
      const queued = state.pendingCandidates.get(from) || []; state.pendingCandidates.delete(from);
      for (const item of queued) await entry.pc.addIceCandidate(item);
    } else if (candidate) {
      if (entry.pc.remoteDescription) await entry.pc.addIceCandidate(candidate);
      else { const list = state.pendingCandidates.get(from) || []; list.push(candidate); state.pendingCandidates.set(from, list); }
    }
  } catch (error) { console.error("WebRTC signal:", error); }
}
function closePeer(id) { const entry = state.peers.get(id); if (!entry) return; entry.pc.close(); entry.audioEl?.remove(); entry.screen?.remove(); state.peers.delete(id); }
function renderMembers() {
  $("member-count").textContent = state.members.length; $("member-list").innerHTML = ""; $("participants").innerHTML = "";
  if (!state.members.length) { $("member-list").textContent = "Personne pour le moment"; return; }
  for (const member of state.members) {
    const me = member.id === state.selfId;
    const row = document.createElement("div"); row.className = "member";
    const avatar = document.createElement("div"); avatar.className = "avatar"; setAvatar(avatar, { username: member.name, avatar: member.avatar });
    const name = document.createElement("span"); name.className = "member-name"; name.textContent = member.name + (me ? " (toi)" : ""); row.append(avatar, name);
    if (!me) { const volume = document.createElement("input"); volume.type = "range"; volume.min = "0"; volume.max = "100"; volume.value = "100"; volume.className = "volume"; volume.title = "Volume du joueur"; volume.oninput = () => { const peer = state.peers.get(member.id); if (peer?.audioEl) peer.audioEl.volume = Number(volume.value) / 100; }; row.append(volume); }
    $("member-list").append(row);
    const card = document.createElement("div"); card.className = "participant"; const big = document.createElement("div"); big.className = "avatar"; setAvatar(big, { username: member.name, avatar: member.avatar });
    const label = document.createElement("strong"); label.textContent = member.name + (me ? " (toi)" : ""); const sub = document.createElement("small"); sub.textContent = me ? (state.micOn ? "Micro actif" : "Micro coupé") : "Connecté"; card.append(big, label, sub); $("participants").append(card);
  }
}
async function enterCall(reply) {
  state.room = reply.roomCode; state.selfId = reply.selfId; state.members = [{ id: state.selfId, name: state.user.username, avatar: state.user.avatar }, ...reply.peers];
  $("display-code").textContent = state.room; $("self-name").textContent = state.user.username; setAvatar($("self-avatar"), state.user);
  $("connection-state").textContent = "En vocal"; $("top-state").textContent = "Connecté · Vocal";
  $("home-view").classList.add("hidden"); $("call-view").classList.remove("hidden"); renderMembers();
  for (const peer of reply.peers) await initiatePeer(peer.id);
  toast("Tu as rejoint le salon !");
}
async function createRoom() {
  message("home-status", "Création du salon…");
  try {
    const socket = await connectSocket(); await getLocalStream();
    const reply = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error("Le serveur n'a pas répondu à la création du salon.")), 12000); socket.emit("create-room", {}, result => { clearTimeout(timer); result?.ok ? resolve(result) : reject(new Error(result?.error || "Création du salon impossible.")); }); });
    await enterCall(reply); message("home-status", "");
  } catch (error) { state.localStream?.getTracks().forEach(track => track.stop()); state.localStream = null; message("home-status", error.message, true); }
}
async function joinRoom() {
  const code = $("room-code").value.trim().toUpperCase();
  if (!/^[A-Z0-9]{6}$/.test(code)) return message("home-status", "Le code doit contenir exactement 6 lettres ou chiffres.", true);
  message("home-status", "Connexion au salon…");
  try {
    const socket = await connectSocket(); await getLocalStream();
    const reply = await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error("Le serveur ne répond pas.")), 12000); socket.emit("join-room", { roomCode: code }, result => { clearTimeout(timer); result?.ok ? resolve(result) : reject(new Error(result?.error || "Impossible de rejoindre.")); }); });
    await enterCall(reply); message("home-status", "");
  } catch (error) { state.localStream?.getTracks().forEach(track => track.stop()); state.localStream = null; message("home-status", error.message, true); }
}
async function leaveRoom() {
  if (state.screenStream) await stopScreenShare(); state.socket?.emit("leave-room");
  for (const id of [...state.peers.keys()]) closePeer(id);
  state.localStream?.getTracks().forEach(track => track.stop()); state.localStream = null;
  state.room = null; state.selfId = null; state.members = []; state.pendingCandidates.clear();
  $("call-view").classList.add("hidden"); showHome(); $("top-state").textContent = "Connecté";
}
async function fullDisconnect() {
  if (state.room) await leaveRoom();
  state.socket?.disconnect(); state.socket = null;
}
function toggleMic() {
  state.micOn = !state.micOn; state.localStream?.getAudioTracks().forEach(track => track.enabled = state.micOn);
  $("mic-btn").classList.toggle("off", !state.micOn); $("mic-btn").querySelector("small").textContent = state.micOn ? "Micro actif" : "Micro coupé"; renderMembers();
}
function toggleDeafen() {
  state.deafened = !state.deafened; for (const peer of state.peers.values()) if (peer.audioEl) peer.audioEl.muted = state.deafened;
  $("deafen-btn").classList.toggle("off", state.deafened); $("deafen-btn").querySelector("small").textContent = state.deafened ? "Son coupé" : "Son actif";
}
function showSources(sources) {
  const list = $("source-list"); list.innerHTML = "";
  for (const source of sources) { const button = document.createElement("button"); button.className = "source-option"; const image = document.createElement("img"); image.src = source.thumbnail; const label = document.createElement("span"); label.textContent = source.name; button.append(image, label); button.onclick = () => { window.diSpeak.chooseShareSource(source.id); $("source-modal").classList.add("hidden"); }; list.append(button); }
  $("source-modal").classList.remove("hidden");
}
window.diSpeak.onShareSources(showSources);
async function startScreenShare() {
  try {
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    state.screenStream = stream; state.screenTrack = stream.getVideoTracks()[0]; $("screen-preview").srcObject = stream; $("screen-area").classList.remove("hidden");
    for (const [id, peer] of state.peers) { peer.pc.addTrack(state.screenTrack, stream); const offer = await peer.pc.createOffer(); await peer.pc.setLocalDescription(offer); state.socket.emit("signal", { to: id, description: peer.pc.localDescription }); }
    state.screenTrack.onended = () => stopScreenShare(); $("share-btn").querySelector("small").textContent = "Arrêter le partage";
  } catch (error) { if (error.name !== "NotAllowedError") toast("Partage impossible : " + error.message); }
}
async function stopScreenShare() {
  if (!state.screenStream) return;
  const oldTrack = state.screenTrack; state.screenStream.getTracks().forEach(track => track.stop());
  for (const [id, peer] of state.peers) { const sender = peer.pc.getSenders().find(item => item.track === oldTrack); if (sender) { peer.pc.removeTrack(sender); const offer = await peer.pc.createOffer(); await peer.pc.setLocalDescription(offer); state.socket.emit("signal", { to: id, description: peer.pc.localDescription }); } }
  state.screenStream = null; state.screenTrack = null; $("screen-preview").srcObject = null; $("screen-area").classList.add("hidden"); $("share-btn").querySelector("small").textContent = "Partager l'écran";
}
function openSettings() {
  $("settings-modal").classList.remove("hidden");
  navigator.mediaDevices.enumerateDevices().then(devices => {
    $("mic-select").innerHTML = ""; devices.filter(d => d.kind === "audioinput").forEach(d => { const option = document.createElement("option"); option.value = d.deviceId; option.textContent = d.label || "Microphone"; $("mic-select").append(option); });
    $("output-select").innerHTML = '<option value="">Sortie par défaut de Windows</option>'; devices.filter(d => d.kind === "audiooutput").forEach(d => { const option = document.createElement("option"); option.value = d.deviceId; option.textContent = d.label || "Sortie audio"; $("output-select").append(option); });
  }).catch(() => {});
}
$("create-btn").onclick = createRoom; $("join-btn").onclick = joinRoom; $("room-code").addEventListener("keydown", event => { if (event.key === "Enter") joinRoom(); });
$("mic-btn").onclick = toggleMic; $("deafen-btn").onclick = toggleDeafen; $("leave-btn").onclick = leaveRoom;
$("share-btn").onclick = () => state.screenStream ? stopScreenShare() : startScreenShare();
$("copy-code").onclick = () => navigator.clipboard.writeText(state.room || "").then(() => toast("Code copié !")).catch(() => toast("Copie impossible."));
$("settings-btn").onclick = openSettings; $("call-settings-btn").onclick = openSettings; $("close-settings").onclick = () => $("settings-modal").classList.add("hidden");
$("cancel-source").onclick = () => { window.diSpeak.cancelShareSource(); $("source-modal").classList.add("hidden"); };
$("mic-select").onchange = async event => {
  if (!state.room) return;
  try { const stream = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: { exact: event.target.value }, echoCancellation: true, noiseSuppression: true }, video: false }); const track = stream.getAudioTracks()[0]; for (const peer of state.peers.values()) { const sender = peer.pc.getSenders().find(s => s.track?.kind === "audio"); if (sender) await sender.replaceTrack(track); } state.localStream.getTracks().forEach(t => t.stop()); state.localStream = new MediaStream([track]); track.enabled = state.micOn; toast("Micro changé."); } catch { toast("Impossible de changer de micro."); }
};
$("output-select").onchange = event => { if (event.target.value) document.querySelectorAll("audio").forEach(audio => audio.setSinkId?.(event.target.value).catch(() => {})); };
window.addEventListener("beforeunload", () => { state.localStream?.getTracks().forEach(track => track.stop()); state.screenStream?.getTracks().forEach(track => track.stop()); state.socket?.disconnect(); });

(async function boot() {
  if (!state.token) return showAuth("login");
  try { const data = await api("/api/me"); state.user = data.user; showHome(); }
  catch { state.token = ""; localStorage.removeItem("dispeak_token"); showAuth("login"); }
})();
