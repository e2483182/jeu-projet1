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
  aux sockets du salon. La présence est comptée par joueur (plusieurs onglets
  sont permis) et par spectateur. Le serveur termine la partie après 60 secondes
  hors ligne. Le navigateur affiche ce délai, mais ne décide pas du résultat.
- **React Router en mode framework** rend les pages côté serveur (SSR) et
  hydrate les composants dans le navigateur.
- **`chess.js`** valide les coups côté serveur. Le frontend l'utilise aussi
  pour afficher les pièces depuis le FEN et guider le joueur avec les coups
  légaux possibles ; le serveur reste l'autorité et refuse tout coup illégal.
- **SQLite (`node:sqlite`)** persiste les joueurs et les parties. En Docker,
  le fichier est placé dans le volume `donnees-echecs`.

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
sont configurées dans `.env`.
Pour lancer les tests d'intégration de l'API :

```powershell
npm test
```

La production peut être compilée avec `npm run build`. Pour un démarrage
manuel, définissez `NODE_ENV=production`, `SESSION_SECRET` et, si nécessaire,
`DATABASE_PATH` avant `npm start`.

## Déploiement avec Docker Compose

Le serveur de déploiement n'a besoin que de Docker avec le plugin Docker
Compose. Il télécharge une image déjà publiée sur GitHub Container Registry ;
le fichier Compose ne construit pas l'image.

1. Chaque push sur `main` exécute les tests, le contrôle TypeScript et le build.
   Si ces étapes réussissent, le workflow publie l'image sur GHCR avec les tags
   `latest` et `sha-<SHA complet>`. Les pull requests vers `main` exécutent les
   validations sans publier d'image.
2. Sur la machine de déploiement, placez `deploy/compose.yml` et créez un
   fichier `deploy/.env` à partir de `deploy/.env.example`.
3. Dans `deploy/.env`, vérifiez `GHCR_OWNER`, `IMAGE_NAME` et `IMAGE_TAG`,
   définissez un `SESSION_SECRET` aléatoire long et unique, puis renseignez les
   identifiants de votre application OAuth GitHub. Enregistrez l'URL de
   rappel indiquée par `GITHUB_CALLBACK_URL` dans les paramètres de cette
   application OAuth. Ce fichier n'est pas suivi par Git ; ne partagez pas
   les secrets.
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

L'application est disponible sur le port indiqué par `PORT` dans `.env`
(3000 par défaut). Les données SQLite restent dans le volume nommé
`donnees-echecs` lorsque le conteneur est remplacé ou redémarré.

Pour construire puis publier une image manuellement depuis la racine du dépôt :

```powershell
docker login ghcr.io
docker build -t ghcr.io/e2483182/jeu-projet1:latest .
docker push ghcr.io/e2483182/jeu-projet1:latest
```

L'authentification GitHub OAuth est nécessaire en production : les identifiants
ne sont jamais intégrés à l'image et doivent être fournis dans `deploy/.env`.
