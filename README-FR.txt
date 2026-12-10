DISPEAK V2 - NODE.JS 26.15.0

CONTENU
- desktop : application Windows Electron
- server : serveur Render (comptes, salons, signalisation WebRTC)

IMPORTANT - SERVEUR RENDER
Le serveur doit être mis à jour avec le contenu du dossier server.
Dans Render, le service doit utiliser :
  Root Directory : server
  Build Command : npm install
  Start Command : npm start

Pour conserver les comptes après redémarrage/redéploiement, ajouter un disque persistant Render :
  Mount Path : /var/data
  Environment Variable : DATA_DIR=/var/data
Sans disque persistant, les comptes stockés dans accounts.json peuvent être perdus lors d'un redémarrage ou redéploiement.

SAUVEGARDES DES COMPTES
- Chaque modification crée une copie de la base précédente dans /var/data/backups.
- Les 10 dernières sauvegardes sont conservées.
- Si accounts.json devient illisible, le serveur tente de restaurer la sauvegarde la plus récente.
- Ces sauvegardes sont sur le même disque Render : elles ne remplacent pas une copie externe périodique.

APPLICATION WINDOWS
1. Ouvrir le dossier desktop dans PowerShell.
2. Vérifier Node : node -v (version attendue : v26.15.0).
3. Installer : npm install
4. Lancer : npm start
5. Pour créer l'installateur Windows : npm run dist
   Le fichier sera dans desktop/dist.

CONFIGURATION
L'adresse du serveur est dans desktop/src/config.js :
https://dispeak.onrender.com
Si tu changes l'adresse Render, modifie serverUrl dans ce fichier.

COMPTES
- Inscription : pseudo, e-mail, mot de passe (8 caractères minimum), photo facultative.
- Les mots de passe sont hachés avec scrypt ; ils ne sont pas stockés en clair.
- Les photos sont limitées et stockées dans la base JSON du serveur.
- Le serveur autorise maintenant les requêtes CORS et les requêtes OPTIONS d'Electron pour que les formulaires fonctionnent.

SALONS
- Le bouton Créer un salon demande au serveur de générer un code unique à 6 caractères.
- Les salons sont temporaires : ils disparaissent quand le dernier participant quitte.
- Maximum 6 personnes par salon.

LIMITES À CONNAÎTRE
- Le serveur de signalisation ne relaie pas la voix. La voix passe en WebRTC directement entre participants.
- Certains réseaux/routeurs nécessitent un serveur TURN pour établir la connexion audio. Les serveurs STUN seuls ne garantissent pas la connexion sur tous les réseaux.
- Ce projet est une base fonctionnelle à tester ; il n'a pas encore fait l'objet d'un audit de sécurité ou d'un test de charge en production.
