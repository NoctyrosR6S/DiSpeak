// Remplace cette URL par l'URL HTTPS de ton serveur cloud déployé.
window.DISPEAK_CONFIG = {
  serverUrl: "https://YOUR-SERVER-HOST",
  iceServers: [
    { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] }
    // Pour ajouter TURN :
    // { urls: "turn:ton-serveur:3478", username: "UTILISATEUR", credential: "MOT_DE_PASSE" }
  ]
};
