import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import request from 'supertest';
import { createApp } from '../../src/serveur';

let server: Server | undefined;
const connexions: AbortController[] = [];

afterEach(async () => {
  for (const connexion of connexions.splice(0)) connexion.abort();
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
    server = undefined;
  }
});

async function ouvrirFlux(url: string, cookie: string) {
  const controleur = new AbortController();
  connexions.push(controleur);
  const reponse = await fetch(url, { headers: { Cookie: cookie }, signal: controleur.signal });
  expect(reponse.status).toBe(200);
  expect(reponse.headers.get('content-type')).toContain('text/event-stream');
  const lecteur = reponse.body!.getReader();
  const premierMessage = await lecteur.read();
  expect(new TextDecoder().decode(premierMessage.value)).toContain(': connecté');
  return lecteur;
}

async function lireNotification(lecteur: ReadableStreamDefaultReader<Uint8Array>) {
  const message = await lecteur.read();
  return new TextDecoder().decode(message.value);
}

async function rapidement<T>(promesse: Promise<T>): Promise<T> {
  let minuteur: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promesse,
      new Promise<never>((_, reject) => {
        minuteur = setTimeout(() => reject(new Error('Notification non reçue rapidement')), 1000);
      }),
    ]);
  } finally {
    clearTimeout(minuteur!);
  }
}

describe('Jeu en direct', () => {
  it('notifie seulement la bonne partie après un coup valide, sans attendre une interrogation', async () => {
    server = createApp().listen(0);
    const hote = request.agent(server);
    const invite = request.agent(server);
    const autre = request.agent(server);
    const loginHote = await hote.post('/api/dev/login').send({ username: 'direct-hote' });
    const loginInvite = await invite.post('/api/dev/login').send({ username: 'direct-invite' });
    await autre.post('/api/dev/login').send({ username: 'direct-autre' });
    const cookieHote = loginHote.headers['set-cookie'][0].split(';')[0];
    const cookieInvite = loginInvite.headers['set-cookie'][0].split(';')[0];

    const creation = await hote.post('/api/rooms/create');
    const gameId: string = creation.body.gameId;
    const port = (server.address() as { port: number }).port;
    const url = `http://127.0.0.1:${port}/api/games/${gameId}/events`;

    expect((await request(server).get(`/api/games/${gameId}/events`)).status).toBe(401);
    expect((await autre.get(`/api/games/${gameId}/events`)).status).toBe(403);
    expect((await hote.get('/api/games/inconnue/events')).status).toBe(404);

    const fluxHote = await ouvrirFlux(url, cookieHote);
    const jointureAttendue = lireNotification(fluxHote);
    const jointure = await invite.post('/api/rooms/join').send({ code: creation.body.code });
    expect(jointure.status).toBe(200);
    expect(await rapidement(jointureAttendue)).toContain('event: changement');

    const blancs = jointure.body.color === 'white' ? invite : hote;
    const noirs = jointure.body.color === 'white' ? hote : invite;
    const cookieNoirs = jointure.body.color === 'white' ? cookieHote : cookieInvite;
    const fluxNoirs = await ouvrirFlux(url, cookieNoirs);
    const notification = lireNotification(fluxNoirs);
    expect((await blancs.post(`/api/games/${gameId}/moves`).send({ from: 'e2', to: 'e5' })).status).toBe(400);

    const autreInvite = request.agent(server);
    await autreInvite.post('/api/dev/login').send({ username: 'direct-autre-invite' });
    const autrePartie = await autre.post('/api/rooms/create');
    const autreJointure = await autreInvite.post('/api/rooms/join').send({ code: autrePartie.body.code });
    const autresBlancs = autreJointure.body.color === 'white' ? autreInvite : autre;
    expect((await autresBlancs.post(`/api/games/${autrePartie.body.gameId}/moves`)
      .send({ from: 'e2', to: 'e4' })).status).toBe(200);
    expect(await Promise.race([
      notification.then(() => 'reçue'),
      new Promise<string>((resolve) => setTimeout(() => resolve('aucune'), 150)),
    ])).toBe('aucune');

    const coup = await blancs.post(`/api/games/${gameId}/moves`).send({ from: 'e2', to: 'e4' });
    expect(coup.status).toBe(200);
    expect(await rapidement(notification)).toContain('event: changement');
    const etat = await noirs.get(`/api/games/${gameId}`);
    expect(etat.body.fen).toBe(coup.body.fen);
    expect(etat.body.moves).toEqual(['e4']);

    const abandonAttendu = lireNotification(fluxNoirs);
    expect((await blancs.post(`/api/games/${gameId}/resign`)).status).toBe(200);
    expect(await rapidement(abandonAttendu)).toContain('event: changement');
    const fin = await noirs.get(`/api/games/${gameId}`);
    expect(fin.body.endReason).toBe('RESIGNATION');
    expect(fin.body.ratings.white.after).not.toBeNull();
    expect(fin.body.ratings.black.after).not.toBeNull();
  });

  it('notifie le coup final et son résultat', async () => {
    server = createApp().listen(0);
    const hote = request.agent(server);
    const invite = request.agent(server);
    const loginHote = await hote.post('/api/dev/login').send({ username: 'direct-mat-hote' });
    const loginInvite = await invite.post('/api/dev/login').send({ username: 'direct-mat-invite' });
    const creation = await hote.post('/api/rooms/create');
    const gameId: string = creation.body.gameId;
    const jointure = await invite.post('/api/rooms/join').send({ code: creation.body.code });
    const blancs = jointure.body.color === 'white' ? invite : hote;
    const noirs = jointure.body.color === 'white' ? hote : invite;
    const loginNoirs = jointure.body.color === 'white' ? loginHote : loginInvite;
    const cookieNoirs = loginNoirs.headers['set-cookie'][0].split(';')[0];
    const port = (server.address() as { port: number }).port;

    for (const [joueur, from, to] of [
      [blancs, 'f2', 'f3'], [noirs, 'e7', 'e5'], [blancs, 'g2', 'g4'],
    ] as const) {
      expect((await joueur.post(`/api/games/${gameId}/moves`).send({ from, to })).status).toBe(200);
    }

    const flux = await ouvrirFlux(`http://127.0.0.1:${port}/api/games/${gameId}/events`, cookieNoirs);
    const notification = lireNotification(flux);
    const coup = await noirs.post(`/api/games/${gameId}/moves`).send({ from: 'd8', to: 'h4' });
    expect(coup.body.endReason).toBe('CHECKMATE');
    expect(await rapidement(notification)).toContain('event: changement');
    const etat = await blancs.get(`/api/games/${gameId}`);
    expect(etat.body.status).toBe('BLACK_WON');
    expect(etat.body.moves.at(-1)).toBe('Qh4#');
    expect(etat.body.ratings.white.after).not.toBeNull();
  });
});
