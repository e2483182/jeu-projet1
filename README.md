# Échecs en ligne

Application web de jeu d'échecs à deux joueurs : une partie privée est créée
avec un code, puis l'adversaire rejoint avec ce code. Les coups et la position
de la partie sont stockés dans SQLite. Socket.IO diffuse les changements aux
joueurs présents dans le salon privé correspondant. À la reconnexion, le
serveur renvoie l'état complet de la partie.

## Choix techniques

- **Express** expose l'API et gère les sessions.
- **Socket.IO** diffuse les changements dans un salon privé par partie.
  La connexion authentifie l'utilisateur avec le cookie de session Express.
  Un utilisateur connecté peut regarder une partie en cours sans y participer ;
  les liens spectateur se copient depuis la page de partie et peuvent être
  collés sur l'accueil. Les liens sont vérifiés pour ne viser qu'une partie du
  site courant.
- Les coups et abandons restent des requêtes HTTP : les règles et autorisations
  sont centralisées dans les routes existantes, puis le résultat est diffusé
  aux sockets du salon. Chaque coup contient la position FEN attendue ; le serveur
  refuse une position périmée. La clôture et les Elo sont enregistrés dans une
  seule transaction. La présence est comptée par joueur (plusieurs onglets sont
  permis) et par connexion spectateur.
- Le serveur termine la partie après 60 secondes hors ligne. Les échéances sont
  sauvegardées en base et reprises au redémarrage ; si les deux joueurs sont
  absents, la première échéance atteinte décide du résultat. Les joueurs présents
  lors d'un arrêt inattendu reçoivent un nouveau délai au redémarrage.
- Chaque joueur dispose de cinq minutes à la pendule. Le temps du joueur au
  trait continue même pendant un arrêt du serveur ; la première échéance entre
  la pendule et une déconnexion termine la partie. Les parties déjà en cours
  reçoivent cinq minutes par joueur lors de la migration. Les navigateurs
  affichent les temps mais seul le serveur décide du résultat.
- **React Router en mode framework** rend les pages côté serveur (SSR) et
  hydrate les composants dans le navigateur.
- **`chess.js`** valide les coups côté serveur. Le frontend l'utilise aussi
  pour afficher les pièces depuis le FEN et guider le joueur avec les coups
  légaux possibles ; le serveur reste l'autorité et refuse tout coup illégal.
- **SQLite (`node:sqlite`)** persiste les joueurs, les parties, les sessions,
  les pendules et les délais de déconnexion. En Docker, le fichier est placé
  dans le volume `donnees-echecs`. Une session expire après sept jours.

## Développement local

Prérequis : Node.js 24 ou supérieur.

```powershell
Copy-Item .env.example .env
npm install
npm run dev
```

Ouvrez <http://localhost:3000>. En développement, entrez un nom pour vous
connecter ; cette connexion factice n'est activée qu'en développement et en
test. Le flux GitHub OAuth est également disponible si les variables OAuth
sont configurées dans `.env`. Le bouton « Se déconnecter », disponible sur les
pages quand le joueur est connecté, termine la session du jeu sans déconnecter
le compte sur GitHub. En partie, la déconnexion lance le délai de retour si
aucun autre onglet ou session du joueur ne suit encore cette partie.
Pour lancer les tests d'intégration de l'API :

```powershell
npm test
```

La production peut être compilée avec `npm run build`. Pour un démarrage
manuel, définissez `NODE_ENV=production`, `SESSION_SECRET` et, si nécessaire,
`DATABASE_PATH` avant `npm start`.

## Lancement local avec Docker Compose

La machine n'a besoin que de Docker avec le plugin Docker Compose. Il télécharge
une image publiée sur GitHub Container Registry ; le fichier Compose ne construit
pas l'image.

1. Chaque push sur `main` exécute les tests, le contrôle TypeScript et le build.
   Si ces étapes réussissent, le workflow publie l'image sur GHCR avec les tags
   `latest` et `sha-<SHA complet>`. Les pull requests vers `main` exécutent les
   validations sans publier d'image.
2. Sur la machine, placez `deploy/compose.yml` et créez un fichier `deploy/.env`
   à partir de `deploy/.env.example` s'il n'existe pas déjà.
3. Dans `deploy/.env`, vérifiez `GHCR_OWNER`, `IMAGE_NAME` et `IMAGE_TAG`,
   définissez un `SESSION_SECRET` aléatoire long et unique, puis renseignez les
   identifiants de votre application OAuth GitHub. Enregistrez l'URL de
   rappel indiquée par `GITHUB_CALLBACK_URL` dans les paramètres de cette
   application OAuth (par défaut `http://localhost:3001/auth/github/callback`).
   Ce fichier n'est pas suivi par Git ; ne partagez pas les secrets.
4. Si le dépôt d'images est privé, connectez Docker à GHCR avec un jeton ayant
   la permission de lecture de paquets :

   ```powershell
   docker login ghcr.io
   ```

5. Démarrez l'application depuis le dossier `deploy` :

   ```powershell
   docker compose pull
   docker compose up -d
   docker compose logs -f
   ```

L'application est disponible uniquement sur cet ordinateur à
`http://localhost:3001`, ou sur le port indiqué par `PORT` dans `.env`.
Compose active `LOCAL_HTTP=1` et lie le port à `127.0.0.1` : le cookie de
session n'est pas chiffré, donc cette configuration ne doit pas être exposée
à Internet ou à un réseau public. Les données SQLite restent dans le volume
nommé `donnees-echecs` lorsque le conteneur est remplacé ou redémarré.

Pour construire puis publier une image manuellement depuis la racine du dépôt :

```powershell
docker login ghcr.io
docker build -t ghcr.io/e2483182/jeu-projet1:latest .
docker push ghcr.io/e2483182/jeu-projet1:latest
```

L'authentification GitHub OAuth est nécessaire en production : les identifiants
ne sont jamais intégrés à l'image et doivent être fournis dans `deploy/.env`.
