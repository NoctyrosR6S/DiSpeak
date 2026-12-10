import { io } from "../node_modules/socket.io-client/build/esm/index.js";
const $ = id => document.getElementById(id);
const state = {
  socket: null, room: null, selfId: null, name: "", localStream: null,
  peers: new Map(), members: [], micOn: true, deafened: false,
  screenStream: null, screenTrack: null, pendingShareResolve: null
};
const config = window.DISPEAK_CONFIG;
const status = (message, error=false) => { $("status").textContent = message; $("status").style.color = error ? "#ed777b" : "#aeb4bd"; };
const toast = message => { const el=$("toast"); el.textContent=message; el.classList.add("show"); setTimeout(()=>el.classList.remove("show"),2200); };
const initials = name => (name || "?").trim().slice(0,2).toUpperCase();
const validConfig = () => config && config.serverUrl && !config.serverUrl.includes("YOUR-SERVER-HOST");

function connectSocket() {
  if (!validConfig()) throw new Error("Configure d'abord l'URL du serveur dans src/config.js.");
  if (state.socket?.connected) return state.socket;
  state.socket = io(config.serverUrl, { transports:["websocket","polling"], reconnection:true, timeout:10000 });
  state.socket.on("connect_error", err => status("Connexion au serveur impossible : " + err.message, true));
  state.socket.on("signal", handleSignal);
  state.socket.on("peer-joined", async peer => {
    // Le nouveau participant initie les connexions vers les membres déjà présents.
    renderMembers();
  });
  state.socket.on("members", members => { state.members=members; renderMembers(); });
  state.socket.on("peer-left", ({id}) => { closePeer(id); renderMembers(); });
  return state.socket;
}

async function getLocalStream() {
  if (state.localStream) return state.localStream;
  state.localStream = await navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation:true, noiseSuppression:true, autoGainControl:true
  }, video:false });
  return state.localStream;
}
function makePeer(peerId) {
  if (state.peers.has(peerId)) return state.peers.get(peerId);
  const pc = new RTCPeerConnection({ iceServers: config.iceServers });
  const entry = { pc, audio:null, screen:null, audioEl:null, name:"Participant", screenSender:null };
  state.peers.set(peerId, entry);
  state.localStream?.getTracks().forEach(track => pc.addTrack(track, state.localStream));
  if (state.screenTrack) entry.screenSender = pc.addTrack(state.screenTrack, state.screenStream);
  pc.onicecandidate = event => {
    if (event.candidate) state.socket.emit("signal", {to:peerId, candidate:event.candidate});
  };
  pc.ontrack = event => {
    const track = event.track;
    if (track.kind === "audio") {
      let audio = entry.audioEl;
      if (!audio) {
        audio = document.createElement("audio"); audio.autoplay=true; audio.playsInline=true;
        document.body.appendChild(audio); entry.audioEl=audio;
      }
      entry.audio = event.streams[0] || new MediaStream([track]);
      audio.srcObject=entry.audio; audio.muted=state.deafened;
      audio.volume=1; audio.play().catch(()=>{});
    } else if (track.kind === "video") {
      const video=document.createElement("video"); video.autoplay=true; video.playsInline=true;
      video.srcObject=event.streams[0] || new MediaStream([track]);
      video.className="remote-screen";
      $("screen-area").classList.remove("hidden");
      $("screen-area").appendChild(video);
      entry.screen=video;
      track.onended=()=>{video.remove(); if (!$("screen-area").querySelector("video")) $("screen-area").classList.add("hidden");};
    }
  };
  pc.onconnectionstatechange = () => {
    if (["failed","closed"].includes(pc.connectionState)) {
      if (pc.connectionState==="failed") toast("Connexion directe échouée. Un serveur TURN peut être nécessaire.");
    }
  };
  return entry;
}
async function initiatePeer(peerId) {
  const entry=makePeer(peerId);
  const offer=await entry.pc.createOffer();
  await entry.pc.setLocalDescription(offer);
  state.socket.emit("signal",{to:peerId,description:entry.pc.localDescription});
}
async function handleSignal({from,description,candidate}) {
  if (!state.room || from===state.selfId) return;
  const entry=makePeer(from);
  try {
    if (description) {
      await entry.pc.setRemoteDescription(description);
      if (description.type==="offer") {
        const answer=await entry.pc.createAnswer();
        await entry.pc.setLocalDescription(answer);
        state.socket.emit("signal",{to:from,description:entry.pc.localDescription});
      }
    } else if (candidate) await entry.pc.addIceCandidate(candidate);
  } catch(e) { console.error("Signal WebRTC:",e); }
}
function closePeer(id) {
  const entry=state.peers.get(id); if (!entry) return;
  entry.pc.close(); entry.audioEl?.remove(); entry.screen?.remove(); state.peers.delete(id);
  if (!$("screen-area").querySelector("video")) $("screen-area").classList.add("hidden");
}
function renderMembers() {
  const members=state.members || [];
  $("member-count").textContent=members.length;
  $("member-list").innerHTML="";
  $("participants").innerHTML="";
  if (!members.length) $("member-list").innerHTML='<div class="empty-members">Personne pour le moment</div>';
  for (const m of members) {
    const me=m.id===state.selfId;
    const row=document.createElement("div"); row.className="member";
    const av=document.createElement("div"); av.className="avatar"; av.textContent=initials(m.name);
    const nm=document.createElement("span"); nm.className="member-name"; nm.textContent=m.name+(me?" (toi)":"");
    row.append(av,nm);
    if (!me) {
      const vol=document.createElement("input"); vol.type="range"; vol.min="0"; vol.max="100"; vol.value="100"; vol.className="volume"; vol.title="Volume du joueur";
      vol.addEventListener("input",()=>{const p=state.peers.get(m.id);if(p?.audioEl)p.audioEl.volume=Number(vol.value)/100;});
      row.append(vol);
    }
    $("member-list").append(row);
    const card=document.createElement("div"); card.className="participant";
    const big=document.createElement("div"); big.className="avatar"; big.textContent=initials(m.name);
    const label=document.createElement("strong"); label.textContent=m.name+(me?" (toi)":"");
    const sub=document.createElement("small"); sub.textContent=me?(state.micOn?"Micro actif":"Micro coupé"):"Connecté";
    card.append(big,label,sub); $("participants").append(card);
  }
}
async function joinRoom(code) {
  const name=$("username").value.trim();
  if (!name) return status("Choisis un pseudo avant de rejoindre.",true);
  if (!/^[A-Z0-9]{5,8}$/.test(code)) return status("Le code doit contenir 5 à 8 lettres ou chiffres.",true);
  try {
    status("Connexion au serveur…");
    const socket=connectSocket();
    await getLocalStream();
    state.name=name;
    const result=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error("Le serveur ne répond pas.")),12000);
      socket.emit("join-room",{roomCode:code,name},reply=>{clearTimeout(timer);reply?.ok?resolve(reply):reject(new Error(reply?.error||"Impossible de rejoindre."));});
    });
    state.room=result.roomCode; state.selfId=result.selfId;
    $("self-name").textContent=name; $("self-avatar").textContent=initials(name);
    $("connection-state").textContent="En vocal"; $("top-state").textContent="Connecté";
    $("room-title").textContent="Salon vocal"; $("display-code").textContent=state.room;
    $("welcome").classList.add("hidden"); $("call-view").classList.remove("hidden");
    state.members=[{id:state.selfId,name},...result.peers]; renderMembers();
    // Seuls les nouveaux clients créent les offres : chaque paire n'est initiée qu'une fois.
    for (const peer of result.peers) await initiatePeer(peer.id);
    status("Connecté.");
  } catch(e) { status(e.message,true); state.localStream?.getTracks().forEach(t=>t.stop()); state.localStream=null; }
}
async function leaveRoom() {
  if (state.screenStream) stopScreenShare();
  state.socket?.emit("leave-room");
  for (const id of [...state.peers.keys()]) closePeer(id);
  state.localStream?.getTracks().forEach(t=>t.stop()); state.localStream=null;
  state.room=null;state.selfId=null;state.members=[];
  $("call-view").classList.add("hidden");$("welcome").classList.remove("hidden");
  $("connection-state").textContent="Hors ligne";$("top-state").textContent="Non connecté";
  $("room-title").textContent="Salon vocal";renderMembers();status("Tu as quitté le salon.");
}
function toggleMic() {
  state.micOn=!state.micOn;
  state.localStream?.getAudioTracks().forEach(t=>t.enabled=state.micOn);
  $("mic-btn").classList.toggle("off",!state.micOn);
  $("mic-btn").querySelector("small").textContent=state.micOn?"Micro actif":"Micro coupé";
  toast(state.micOn?"Micro activé":"Micro coupé");renderMembers();
}
function toggleDeafen() {
  state.deafened=!state.deafened;
  for (const p of state.peers.values()) if(p.audioEl)p.audioEl.muted=state.deafened;
  $("deafen-btn").classList.toggle("off",state.deafened);
  $("deafen-btn").querySelector("small").textContent=state.deafened?"Sourdine activée":"Son actif";
  toast(state.deafened?"Son des autres coupé":"Son réactivé");
}
function showSources(sources) {
  const modal=$("source-modal"), list=$("source-list");list.innerHTML="";
  for(const s of sources){
    const b=document.createElement("button");b.className="source-option";
    const img=document.createElement("img");img.src=s.thumbnail;
    const name=document.createElement("span");name.textContent=s.name;
    b.append(img,name);b.onclick=()=>{window.diSpeak.chooseShareSource(s.id);modal.classList.add("hidden");};list.append(b);
  }
  modal.classList.remove("hidden");
}
window.diSpeak.onShareSources(showSources);
async function startScreenShare() {
  try {
    const stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30},width:{ideal:1280},height:{ideal:720}},audio:false});
    state.screenStream=stream;state.screenTrack=stream.getVideoTracks()[0];
    $("screen-preview").srcObject=stream;$("screen-area").classList.remove("hidden");
    for(const p of state.peers.values()){p.screenSender=p.pc.addTrack(state.screenTrack,stream);const offer=await p.pc.createOffer();await p.pc.setLocalDescription(offer);state.socket.emit("signal",{to:[...state.peers].find(([,v])=>v===p)?.[0],description:p.pc.localDescription});}
    state.screenTrack.onended=stopScreenShare;
    $("share-btn").querySelector("small").textContent="Arrêter le partage";
    toast("Partage d'écran démarré.");
  } catch(e) { if(e.name!=="NotAllowedError") toast("Impossible de partager : "+e.message); }
}
async function stopScreenShare() {
  if(!state.screenStream)return;
  state.screenStream.getTracks().forEach(t=>t.stop());
  for(const p of state.peers.values()){
    const sender=p.pc.getSenders().find(s=>s.track===state.screenTrack);
    if(sender){p.pc.removeTrack(sender);const offer=await p.pc.createOffer();await p.pc.setLocalDescription(offer);const id=[...state.peers].find(([,v])=>v===p)?.[0];if(id)state.socket.emit("signal",{to:id,description:p.pc.localDescription});}
  }
  state.screenStream=null;state.screenTrack=null;$("screen-preview").srcObject=null;$("screen-area").classList.add("hidden");
  $("share-btn").querySelector("small").textContent="Partager l'écran";
}
$("create-btn").onclick=async()=>{const code=Math.random().toString(36).slice(2,8).toUpperCase();await joinRoom(code);};
$("join-btn").onclick=()=>joinRoom($("room-code").value.toUpperCase().trim());
$("room-code").addEventListener("keydown",e=>{if(e.key==="Enter")$("join-btn").click();});
$("mic-btn").onclick=toggleMic;$("deafen-btn").onclick=toggleDeafen;$("leave-btn").onclick=leaveRoom;
$("share-btn").onclick=()=>state.screenStream?stopScreenShare():startScreenShare();
$("copy-code").onclick=()=>navigator.clipboard.writeText(state.room||"").then(()=>toast("Code copié !"));
$("settings-btn").onclick=async()=>{
  $("settings-modal").classList.remove("hidden");
  try{
    const devices=await navigator.mediaDevices.enumerateDevices();
    $("mic-select").innerHTML="";
    devices.filter(d=>d.kind==="audioinput").forEach(d=>{const o=document.createElement("option");o.value=d.deviceId;o.textContent=d.label||"Microphone";$("mic-select").append(o);});
    $("output-select").innerHTML='<option value="">Sortie par défaut de Windows</option>';
    devices.filter(d=>d.kind==="audiooutput").forEach(d=>{const o=document.createElement("option");o.value=d.deviceId;o.textContent=d.label||"Sortie audio";$("output-select").append(o);});
  }catch(e){}
};
$("close-settings").onclick=()=>$("settings-modal").classList.add("hidden");
$("cancel-source").onclick=()=>{window.diSpeak.cancelShareSource();$("source-modal").classList.add("hidden");};
$("mic-select").onchange=async e=>{
  if(!state.room)return toast("Rejoins un salon pour changer de micro.");
  try{
    const stream=await navigator.mediaDevices.getUserMedia({audio:{deviceId:{exact:e.target.value},echoCancellation:true,noiseSuppression:true},video:false});
    const newTrack=stream.getAudioTracks()[0];
    for(const p of state.peers.values()){const sender=p.pc.getSenders().find(s=>s.track?.kind==="audio");if(sender)await sender.replaceTrack(newTrack);}
    state.localStream.getAudioTracks().forEach(t=>t.stop());state.localStream=new MediaStream([newTrack]);newTrack.enabled=state.micOn;
    toast("Microphone changé.");
  }catch(err){toast("Impossible de changer de microphone.");}
};
$("output-select").onchange=async e=>{
  if(!e.target.value)return;
  document.querySelectorAll("audio").forEach(a=>{if(a.setSinkId)a.setSinkId(e.target.value).catch(()=>{});});
};
window.addEventListener("beforeunload",()=>{state.localStream?.getTracks().forEach(t=>t.stop());state.screenStream?.getTracks().forEach(t=>t.stop());state.socket?.disconnect();});
