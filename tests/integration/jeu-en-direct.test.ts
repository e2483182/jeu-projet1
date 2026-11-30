import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type Server as HttpServer } from 'node:http';
import request from 'supertest';
import { io as clientIO, type Socket as ClientSocket } from 'socket.io-client';
import { createApp } from '../../src/serveur';
import { attacherSocketIO } from '../../src/partie/socket';
import { gameRepository } from '../../src/repository/game';
import { db } from '../../src/repository/db';

let server: HttpServer | undefined;
let socketServer: ReturnType<typeof attacherSocketIO> | undefined;
const clients: ClientSocket[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) client.disconnect();
  if (socketServer) {
    const io = socketServer;
    socketServer = undefined;
    await new Promise<void>((resolve) => io.close(() => resolve()));
  }
  if (server?.listening) {
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
  }
  server = undefined;
});

async function creerServeur(delaiDeconnexionMs?: number) {
  const app = createApp();
  server = createServer(app);
  socketServer = attacherSocketIO(server, app, app.locals.sessionMiddleware, { delaiDeconnexionMs });
  await new Promise<void>((resolve) => server!.listen(0, resolve));
  const adresse = server.address();
  if (!adresse || typeof adresse === 'string') throw new Error('Adresse HTTP indisponible');
  return { app, port: adresse.port };
}

async function connecter(port: number, cookie?: string) {
  const socket = clientIO(`http://127.0.0.1:${port}`, {
    forceNew: true,
    reconnection: false,
    extraHeaders: cookie ? { Cookie: cookie } : undefined,
  });
  clients.push(socket);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });
  return socket;
}

async function rejoindre(socket: ClientSocket, gameId: string): Promise<string | undefined> {
  return new Promise((resolve) => socket.emit('partie:rejoindre', gameId, (resultat: { error?: string }) => {
    resolve(resultat.error);
  }));
}

function attendre<T>(socket: ClientSocket, evenement: string, predicate: (valeur: T) => boolean = () => true) {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.off(evenement, recevoir);
      reject(new Error(`Délai dépassé pour ${evenement}`));
    }, 2000);
    function recevoir(valeur: T) {
      if (!predicate(valeur)) return;
      clearTimeout(timeout);
      socket.off(evenement, recevoir);
      resolve(valeur);
    }
    socket.on(evenement, recevoir);
  });
}

async function creerPartieEnCours(port: number, suffixe: string) {
  const hote = request.agent(`http://127.0.0.1:${port}`);
  const invite = request.agent(`http://127.0.0.1:${port}`);
  const loginHote = await hote.post('/api/dev/login').send({ username: `socket-hote-${suffixe}` });
  const loginInvite = await invite.post('/api/dev/login').send({ username: `socket-invite-${suffixe}` });
  const creation = await hote.post('/api/rooms/create');
  const jointure = await invite.post('/api/rooms/join').send({ code: creation.body.code });
  expect(jointure.status).toBe(200);
  return {
    hote,
    invite,
    gameId: creation.body.gameId as string,
    cookieHote: loginHote.headers['set-cookie'][0].split(';')[0] as string,
    cookieInvite: loginInvite.headers['set-cookie'][0].split(';')[0] as string,
    blancs: jointure.body.color === 'white' ? invite : hote,
    noirs: jointure.body.color === 'white' ? hote : invite,
    cookieBlancs: (jointure.body.color === 'white' ? loginInvite : loginHote).headers['set-cookie'][0].split(';')[0] as string,
    cookieNoirs: (jointure.body.color === 'white' ? loginHote : loginInvite).headers['set-cookie'][0].split(';')[0] as string,
  };
}

describe('Jeu en direct par Socket.IO', () => {
  it('authentifie par cookie, diffuse les coups du salon et restaure l’état après reconnexion', async () => {
    const { port } = await creerServeur();
    const partie = await creerPartieEnCours(port, 'coup');
    const socketHote = await connecter(port, partie.cookieBlancs);
    const hotePret = attendre<{ gameId: string }>(socketHote, 'partie:etat', (etat) => etat.gameId === partie.gameId);
    expect(await rejoindre(socketHote, partie.gameId)).toBeUndefined();
    await hotePret;

    const socketAdversaire = await connecter(port, partie.cookieNoirs);
    const adversairePret = attendre<{ moves: string[] }>(socketAdversaire, 'partie:etat');
    expect(await rejoindre(socketAdversaire, partie.gameId)).toBeUndefined();
    await adversairePret;

    const coupsAdverses = attendre<{ moves: string[]; fen: string }>(
      socketAdversaire,
      'partie:etat',
      (etat) => etat.moves.length === 1,
    );
    const coup = await partie.blancs.post(`/api/games/${partie.gameId}/moves`)
      .send({ from: 'e2', to: 'e4', expectedFen: gameRepository.findById(partie.gameId)!.fen });
    expect(coup.status).toBe(200);
    const etatAdverse = await coupsAdverses;
    expect(etatAdverse.moves).toEqual(['e4']);
    expect(etatAdverse.fen).toBe(coup.body.fen);

    socketAdversaire.disconnect();
    const socketReconnexion = await connecter(port, partie.cookieNoirs);
    const etatRestaure = attendre<{ fen: string; moves: string[] }>(
      socketReconnexion,
      'partie:etat',
      (etat) => etat.moves.length === 1,
    );
    expect(await rejoindre(socketReconnexion, partie.gameId)).toBeUndefined();
    expect(await etatRestaure).toMatchObject({ fen: coup.body.fen, moves: ['e4'] });
  });

  it('authentifie les spectateurs par cookie et autorise un joueur externe à suivre la partie', async () => {
    const { port } = await creerServeur();
    const partie = await creerPartieEnCours(port, 'spectateur');

    const joueurBlanc = await connecter(port, partie.cookieBlancs);
    expect(await rejoindre(joueurBlanc, partie.gameId)).toBeUndefined();
    const joueurNoir = await connecter(port, partie.cookieNoirs);
    expect(await rejoindre(joueurNoir, partie.gameId)).toBeUndefined();

    const anonyme = clientIO(`http://127.0.0.1:${port}`, {
      forceNew: true,
      reconnection: false,
    });
    clients.push(anonyme);
    await expect(new Promise((_, reject) => anonyme.once('connect_error', reject)))
      .rejects.toThrow(/authentifié/i);

    const compteSpectateur = request.agent(`http://127.0.0.1:${port}`);
    const loginSpectateur = await compteSpectateur.post('/api/dev/login')
      .send({ username: 'socket-spectateur-connecte' });
    const cookieSpectateur = loginSpectateur.headers['set-cookie'][0].split(';')[0] as string;
    const spectateur = await connecter(port, cookieSpectateur);
    const compteBlancs = attendre<{ count: number }>(
      joueurBlanc,
      'partie:spectateurs',
      (etat) => etat.count === 1,
    );
    const compteNoirs = attendre<{ count: number }>(
      joueurNoir,
      'partie:spectateurs',
      (etat) => etat.count === 1,
    );
    const etatInitial = attendre<{ gameId: string }>(
      spectateur,
      'partie:etat',
      (etat) => etat.gameId === partie.gameId,
    );
    expect(await rejoindre(spectateur, partie.gameId)).toBeUndefined();
    await etatInitial;
    expect((await compteBlancs).count).toBe(1);
    expect((await compteNoirs).count).toBe(1);

    const miseAJour = attendre<{ moves: string[] }>(
      spectateur,
      'partie:etat',
      (etat) => etat.moves.length === 1,
    );
    expect((await partie.blancs.post(`/api/games/${partie.gameId}/moves`)
      .send({ from: 'e2', to: 'e4', expectedFen: gameRepository.findById(partie.gameId)!.fen })).status).toBe(200);
    expect((await miseAJour).moves).toEqual(['e4']);

    expect((await request(`http://127.0.0.1:${port}`)
      .get(`/api/games/${partie.gameId}`)).status).toBe(200);
    expect((await request(`http://127.0.0.1:${port}`)
      .post(`/api/games/${partie.gameId}/moves`).send({ from: 'e2', to: 'e4' })).status).toBe(401);
    expect((await request(`http://127.0.0.1:${port}`)
      .post(`/api/games/${partie.gameId}/resign`)).status).toBe(401);

    expect((await compteSpectateur.get(`/api/games/${partie.gameId}`)).status).toBe(200);
    expect((await compteSpectateur.post(`/api/games/${partie.gameId}/moves`)
      .send({ from: 'e2', to: 'e4' })).status).toBe(403);
    expect((await compteSpectateur.post(`/api/games/${partie.gameId}/resign`)).status).toBe(403);

    const refusCoupSocket = await new Promise<{ error: string }>((resolve) => {
      spectateur.emit('partie:coup', { from: 'e7', to: 'e5' }, resolve);
    });
    expect(refusCoupSocket.error).toMatch(/HTTP/i);
    const refusAbandonSocket = await new Promise<{ error: string }>((resolve) => {
      spectateur.emit('partie:abandon', resolve);
    });
    expect(refusAbandonSocket.error).toMatch(/HTTP/i);

    const compteBlancsApresDeconnexion = attendre<{ count: number }>(
      joueurBlanc,
      'partie:spectateurs',
      (etat) => etat.count === 0,
    );
    const compteNoirsApresDeconnexion = attendre<{ count: number }>(
      joueurNoir,
      'partie:spectateurs',
      (etat) => etat.count === 0,
    );
    spectateur.disconnect();
    expect((await compteBlancsApresDeconnexion).count).toBe(0);
    expect((await compteNoirsApresDeconnexion).count).toBe(0);
  });

  it('garde le joueur en ligne tant qu’un de ses onglets reste connecté', async () => {
    const { port } = await creerServeur();
    const partie = await creerPartieEnCours(port, 'onglets');
    const adversaire = await connecter(port, partie.cookieInvite);
    expect(await rejoindre(adversaire, partie.gameId)).toBeUndefined();

    const premierOnglet = await connecter(port, partie.cookieHote);
    const enLigne = attendre<{ online: boolean }>(
      adversaire,
      'partie:presence',
      (etat) => etat.online,
    );
    expect(await rejoindre(premierOnglet, partie.gameId)).toBeUndefined();
    expect((await enLigne).online).toBe(true);

    const secondOnglet = await connecter(port, partie.cookieHote);
    expect(await rejoindre(secondOnglet, partie.gameId)).toBeUndefined();
    const horsLigne = attendre(adversaire, 'partie:presence', (etat: { online: boolean }) => !etat.online);
    premierOnglet.disconnect();
    await expect(Promise.race([
      horsLigne,
      new Promise((resolve) => setTimeout(() => resolve('toujours-en-ligne'), 100)),
    ])).resolves.toBe('toujours-en-ligne');
    secondOnglet.disconnect();
  });

  it('annonce la déconnexion, accepte le retour et laisse le délai de fin au serveur', async () => {
    const { port } = await creerServeur(250);
    const partie = await creerPartieEnCours(port, 'deconnexion');
    const socketAdversaire = await connecter(port, partie.cookieNoirs);
    expect(await rejoindre(socketAdversaire, partie.gameId)).toBeUndefined();
    const socketJoueur = await connecter(port, partie.cookieBlancs);
    expect(await rejoindre(socketJoueur, partie.gameId)).toBeUndefined();

    const annonceHorsLigne = attendre<{
      playerId: string;
      online: boolean;
      reconnectDeadline: number;
    }>(socketAdversaire, 'partie:presence', (etat) => !etat.online);
    socketJoueur.disconnect();
    const annonce = await annonceHorsLigne;
    expect(annonce.reconnectDeadline).toBeGreaterThan(Date.now());

    const annonceEnLigne = attendre<{ online: boolean }>(
      socketAdversaire,
      'partie:presence',
      (etat) => etat.online,
    );
    const retour = await connecter(port, partie.cookieBlancs);
    expect(await rejoindre(retour, partie.gameId)).toBeUndefined();
    expect((await annonceEnLigne).online).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await partie.hote.get(`/api/games/${partie.gameId}`)).body.status).toBe('IN_PROGRESS');

    const nouvelleDeconnexion = attendre(socketAdversaire, 'partie:presence', (etat: { online: boolean }) => !etat.online);
    retour.disconnect();
    await nouvelleDeconnexion;
    const finAdverse = attendre<{ status: string; endReason: string }>(
      socketAdversaire,
      'partie:etat',
      (etat) => etat.endReason === 'DISCONNECTION',
    );
    const fin = await finAdverse;
    expect(fin.status).toBe('BLACK_WON');
    const etatFinal = await partie.noirs.get(`/api/games/${partie.gameId}`);
    expect(etatFinal.body.ratings.black.after).toBe(1010);
    expect(etatFinal.body.ratings.white.after).toBe(990);
  });

  it('déconnecte un joueur depuis sa session et annonce sa défaite après le délai', async () => {
    const delai = 300;
    const { port } = await creerServeur(delai);
    const partie = await creerPartieEnCours(port, 'logout-partie');
    const adversaire = await connecter(port, partie.cookieNoirs);
    expect(await rejoindre(adversaire, partie.gameId)).toBeUndefined();
    const joueur = await connecter(port, partie.cookieBlancs);
    expect(await rejoindre(joueur, partie.gameId)).toBeUndefined();

    const horsLigne = attendre<{ online: boolean; remainingMs: number }>(
      adversaire, 'partie:presence',
      (etat) => !etat.online && typeof etat.remainingMs === 'number',
    );
    const fin = attendre<{ status: string; endReason: string }>(
      adversaire, 'partie:etat', (etat) => etat.endReason === 'DISCONNECTION',
    );
    expect((await partie.blancs.post('/api/logout')).status).toBe(204);
    const annonce = await horsLigne;
    expect(annonce.remainingMs).toBeGreaterThan(0);
    expect(annonce.remainingMs).toBeLessThanOrEqual(delai);
    expect(await fin).toMatchObject({ status: 'BLACK_WON', endReason: 'DISCONNECTION' });
  });

  it('récits 9 et 10 : temps restant, position retrouvée, puis victoire par abandon', async () => {
    const delai = 300;
    const { port } = await creerServeur(delai);
    const partie = await creerPartieEnCours(port, 'retour');
    const adversaire = await connecter(port, partie.cookieNoirs);
    expect(await rejoindre(adversaire, partie.gameId)).toBeUndefined();
    const joueur = await connecter(port, partie.cookieBlancs);
    expect(await rejoindre(joueur, partie.gameId)).toBeUndefined();

    const coup = await partie.blancs.post(`/api/games/${partie.gameId}/moves`)
      .send({ from: 'e2', to: 'e4', expectedFen: gameRepository.findById(partie.gameId)!.fen });
    expect(coup.status).toBe(200);

    const horsLigne = attendre<{ online: boolean; remainingMs: number }>(
      adversaire,
      'partie:presence',
      (etat) => !etat.online && typeof etat.remainingMs === 'number',
    );
    joueur.disconnect();
    const annonce = await horsLigne;
    expect(annonce.remainingMs).toBeGreaterThan(0);
    expect(annonce.remainingMs).toBeLessThanOrEqual(delai);

    const rechargement = await partie.blancs.get(`/api/games/${partie.gameId}`);
    expect(rechargement.status).toBe(200);
    expect(rechargement.body.status).toBe('IN_PROGRESS');
    expect(rechargement.body.moves).toEqual(['e4']);
    expect(rechargement.body.fen).toBe(coup.body.fen);

    const retour = await connecter(port, partie.cookieBlancs);
    const etatRestaure = attendre<{ moves: string[]; fen: string; status: string }>(
      retour,
      'partie:etat',
      (etat) => etat.moves.length === 1,
    );
    expect(await rejoindre(retour, partie.gameId)).toBeUndefined();
    expect(await etatRestaure).toMatchObject({
      status: 'IN_PROGRESS',
      moves: ['e4'],
      fen: coup.body.fen,
    });

    const fin = attendre<{ status: string; endReason: string }>(
      adversaire,
      'partie:etat',
      (etat) => etat.endReason === 'DISCONNECTION',
    );
    retour.disconnect();
    expect(await fin).toMatchObject({ status: 'BLACK_WON', endReason: 'DISCONNECTION' });

    const historique = await partie.noirs.get('/api/me/history');
    expect(historique.status).toBe(200);
    expect(historique.body[0].resultat).toBe('victoire');
    expect(historique.body[0].endReason).toBe('DISCONNECTION');
    expect(historique.body[0].ratings.black.after).toBe(1010);
    expect(historique.body[0].ratings.white.after).toBe(990);
  });

  it('reprend le délai de déconnexion initial après un redémarrage', async () => {
    const delai = 500;
    const { port } = await creerServeur(delai);
    const partie = await creerPartieEnCours(port, 'redemarrage-delai');
    const adversaire = await connecter(port, partie.cookieNoirs);
    await rejoindre(adversaire, partie.gameId);
    const joueur = await connecter(port, partie.cookieBlancs);
    await rejoindre(joueur, partie.gameId);
    const horsLigne = attendre<{ playerId: string; reconnectDeadline: number }>(
      adversaire, 'partie:presence', (etat) => Boolean(etat.reconnectDeadline),
    );
    joueur.disconnect();
    const annonce = await horsLigne;
    await new Promise<void>((resolve) => socketServer!.close(() => resolve()));
    socketServer = undefined;
    server = undefined;

    await new Promise((resolve) => setTimeout(resolve, 100));
    const redemarre = await creerServeur(delai);
    expect(gameRepository.disconnectDeadline(partie.gameId, annonce.playerId)).toBe(annonce.reconnectDeadline);
    const retourAdversaire = await connecter(redemarre.port, partie.cookieNoirs);
    const fin = attendre<{ endReason: string; status: string }>(
      retourAdversaire, 'partie:etat', (etat) => etat.endReason === 'DISCONNECTION',
    );
    await rejoindre(retourAdversaire, partie.gameId);
    expect(await fin).toMatchObject({ status: 'BLACK_WON', endReason: 'DISCONNECTION' });
    expect(Date.now()).toBeGreaterThanOrEqual(annonce.reconnectDeadline);
    expect(Date.now() - annonce.reconnectDeadline).toBeLessThan(400);
  });

  it('ne laisse pas un joueur revenir après un délai expiré pendant l’arrêt', async () => {
    const { port } = await creerServeur(200);
    const partie = await creerPartieEnCours(port, 'delai-expire-hors-ligne');
    const adversaire = await connecter(port, partie.cookieNoirs);
    await rejoindre(adversaire, partie.gameId);
    const joueur = await connecter(port, partie.cookieBlancs);
    await rejoindre(joueur, partie.gameId);
    const horsLigne = attendre<{ reconnectDeadline: number }>(
      adversaire, 'partie:presence', (etat) => Boolean(etat.reconnectDeadline),
    );
    joueur.disconnect();
    const annonce = await horsLigne;
    await new Promise<void>((resolve) => socketServer!.close(() => resolve()));
    socketServer = undefined;
    server = undefined;
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, annonce.reconnectDeadline - Date.now()) + 30));

    const redemarre = await creerServeur(200);
    const retour = await connecter(redemarre.port, partie.cookieBlancs);
    const etat = attendre<{ status: string; endReason: string }>(retour, 'partie:etat');
    await rejoindre(retour, partie.gameId);
    expect(await etat).toMatchObject({ status: 'BLACK_WON', endReason: 'DISCONNECTION' });
  });

  it('fait continuer la pendule après un redémarrage et clôture la partie côté serveur', async () => {
    const { port } = await creerServeur(2000);
    const partie = await creerPartieEnCours(port, 'redemarrage-pendule');
    const blancs = await connecter(port, partie.cookieBlancs);
    const noirs = await connecter(port, partie.cookieNoirs);
    await rejoindre(blancs, partie.gameId);
    await rejoindre(noirs, partie.gameId);
    db.prepare('UPDATE games SET black_clock_ms = 400 WHERE id = ?').run(partie.gameId);

    const coup = await partie.blancs.post(`/api/games/${partie.gameId}/moves`)
      .send({ from: 'e2', to: 'e4', expectedFen: gameRepository.findById(partie.gameId)!.fen });
    expect(coup.status).toBe(200);
    expect(coup.body.clock.running).toBe('black');
    expect(coup.body.clock.blackMs).toBeLessThanOrEqual(400);
    expect(coup.body.clock.blackMs).toBeGreaterThan(0);
    expect(coup.body.clock.whiteMs).toBeLessThanOrEqual(300000);

    await new Promise<void>((resolve) => socketServer!.close(() => resolve()));
    socketServer = undefined;
    server = undefined;
    await new Promise((resolve) => setTimeout(resolve, 150));
    const redemarre = await creerServeur(2000);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const etat = await request(`http://127.0.0.1:${redemarre.port}`).get(`/api/games/${partie.gameId}`);
    expect(etat.body.status).toBe('WHITE_WON');
    expect(etat.body.endReason).toBe('TIMEOUT');
    expect(etat.body.clock.blackMs).toBe(0);
    expect(etat.body.clock.running).toBeNull();
  });
});
