# DiSpeak — application vocale Windows

DiSpeak est un prototype fonctionnel de salon vocal de bureau : salons par code, micro, sourdine locale (deafen), volume individuel, partage d'écran et interface sombre inspirée des applications de chat.

## Architecture
- `desktop/` : application Windows Electron.
- `server/` : serveur cloud de signalisation Socket.IO (à déployer sur Render, Railway ou un VPS).
- Audio/vidéo : WebRTC pair-à-pair en maillage. Le serveur ne reçoit pas le flux audio/vidéo.
- STUN public configuré par défaut. Pour fiabiliser les connexions derrière certains routeurs, configure un serveur TURN (voir ci-dessous).

## Prérequis
- Windows 10/11 64 bits
- Node.js LTS (20 ou 22) installé depuis https://nodejs.org/
- Connexion Internet

## 1) Déployer le serveur cloud
1. Crée un dépôt Git et pousse le dossier `server/` dedans (ou importe le projet complet).
2. Sur Render : crée un **Web Service**, choisis le dépôt et indique `server` comme Root Directory.
3. Build Command : `npm install`
4. Start Command : `npm start`
5. Ajoute une variable d'environnement `CLIENT_ORIGIN` avec `*` pour le premier test. En production, remplace-la par une politique CORS restrictive si tu héberges aussi une page web.
6. Déploie. Copie l'URL HTTPS fournie, par exemple `https://dispeak-signaling.onrender.com`.

Le serveur doit être accessible en HTTPS/WSS depuis les PC de tes amis. Le plan gratuit de certains hébergeurs peut mettre le service en veille.

## 2) Configurer l'application
Ouvre `desktop/src/config.js` et remplace `https://YOUR-SERVER-HOST` par l'URL HTTPS de ton serveur, sans slash final.

## 3) Tester depuis le dossier desktop
Ouvre PowerShell dans `desktop/`, puis :
```powershell
npm install
npm start
```
Autorise DiSpeak dans le pare-feu Windows si Windows le demande. Pour un test à plusieurs, chaque personne doit utiliser la même URL de serveur.

## 4) Construire le fichier .exe
Dans `desktop/` :
```powershell
npm run dist
```
Le programme d'installation sera créé dans `desktop/dist/` (fichier `DiSpeak Setup x.x.x.exe`). Envoie ce fichier à tes amis. Ils n'ont pas besoin d'installer Node.js.

## Utilisation
1. Lance DiSpeak et choisis un pseudo.
2. Clique sur « Créer un salon » ou saisis le code d'un ami.
3. Partage le code du salon.
4. Utilise Micro, Sourdine et Partager l'écran dans la barre du bas.
5. Le volume de chaque participant se règle sur sa ligne.

## Important : réseau, sécurité et limites
- Le prototype utilise une connexion WebRTC en maillage : chaque PC envoie son flux aux autres. Cela convient à un petit groupe (en pratique 2 à 5 personnes selon les connexions), pas à de grands salons.
- Le serveur de signalisation ne relaie pas les flux. Pour les réseaux stricts/NAT, configure un TURN chiffré (coturn ou fournisseur TURN) et ajoute ses identifiants dans `desktop/src/config.js` (`iceServers`). Sans TURN, certains utilisateurs peuvent ne pas réussir à se connecter.
- Le partage d'écran dépend des autorisations Windows et peut réduire les FPS du jeu. Il n'existe pas de garantie « zéro perte de FPS ».
- Cette première version n'inclut pas encore de comptes, chiffrement de bout en bout applicatif, modération avancée, chat texte persistant ni mises à jour automatiques.
- N'utilise pas un serveur public sans protection pour une communauté ouverte : ajoute authentification, limites anti-abus, validation stricte et supervision avant une diffusion large.
