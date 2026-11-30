import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/serveur';
import { gameRepository } from '../../src/repository/game';
import { db } from '../../src/repository/db';

function jouer(joueur: ReturnType<typeof request.agent>, gameId: string, from: string, to: string) {
  const expectedFen = gameRepository.findById(gameId)!.fen;
  return joueur.post(`/api/games/${gameId}/moves`).send({ from, to, expectedFen });
}

async function creerPartieEnCours(app: ReturnType<typeof createApp>) {
  const hote = request.agent(app);
  const invite = request.agent(app);
  await hote.post('/api/dev/login').send({ username: 'alice' });
  await invite.post('/api/dev/login').send({ username: 'bob' });

  const creation = await hote.post('/api/rooms/create');
  const { code, gameId } = creation.body;
  const jointure = await invite.post('/api/rooms/join').send({ code });

  // Identifie qui a les blancs pour jouer dans le bon ordre.
  const blancs = jointure.body.color === 'white' ? invite : hote;
  const noirs = jointure.body.color === 'white' ? hote : invite;

  return { gameId, blancs, noirs };
}

describe("Récit 4 : jouer un coup", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp();
  });

  it("joue un coup légal quand c'est son tour", async () => {
    const { gameId, blancs } = await creerPartieEnCours(app);

    const reponse = await jouer(blancs, gameId, 'e2', 'e4');

    expect(reponse.status).toBe(200);
    expect(reponse.body.moves).toEqual(['e4']);
    expect(reponse.body.turn).toBe('black');
    expect(reponse.body.status).toBe('IN_PROGRESS');
  });

  it("refuse un coup hors tour", async () => {
    const { gameId, noirs } = await creerPartieEnCours(app);

    const reponse = await noirs
      .post(`/api/games/${gameId}/moves`)
      .send({ from: 'e7', to: 'e5' });

    expect(reponse.status).toBe(409);
  });

  it("refuse un coup illégal", async () => {
    const { gameId, blancs } = await creerPartieEnCours(app);

    const reponse = await jouer(blancs, gameId, 'e2', 'e5');

    expect(reponse.status).toBe(400);
  });

  it("refuse un coup joué par quelqu'un qui ne participe pas à la partie", async () => {
    const { gameId } = await creerPartieEnCours(app);
    const etranger = request.agent(app);
    await etranger.post('/api/dev/login').send({ username: 'carla' });

    const reponse = await etranger
      .post(`/api/games/${gameId}/moves`)
      .send({ from: 'e2', to: 'e4' });

    expect(reponse.status).toBe(403);
  });

  it("détecte l'échec et mat (mat du berger) et refuse un coup après la fin", async () => {
    const { gameId, blancs, noirs } = await creerPartieEnCours(app);

    // Mat du berger : 1.e4 e5 2.Dh5 Cc6 3.Fc4 Cf6?? 4.Dxf7#
    await jouer(blancs, gameId, 'e2', 'e4');
    await jouer(noirs, gameId, 'e7', 'e5');
    await jouer(blancs, gameId, 'd1', 'h5');
    await jouer(noirs, gameId, 'b8', 'c6');
    await jouer(blancs, gameId, 'f1', 'c4');
    const avantDernierCoup = await jouer(noirs, gameId, 'g8', 'f6');

    expect(avantDernierCoup.status).toBe(200);
    const coupFinal = await jouer(blancs, gameId, 'h5', 'f7');

    expect(coupFinal.status).toBe(200);
    expect(coupFinal.body.status).toBe('WHITE_WON');
    expect(coupFinal.body.endReason).toBe('CHECKMATE');

    const coupApresLaFin = await noirs
      .post(`/api/games/${gameId}/moves`)
      .send({ from: 'e8', to: 'e7' });
    expect(coupApresLaFin.status).toBe(409);
  });

  it('refuse une position périmée et deux coups simultanés sur la même position', async () => {
    const { gameId, blancs, noirs } = await creerPartieEnCours(app);
    const initiale = gameRepository.findById(gameId)!.fen;
    const coups = await Promise.all([
      blancs.post(`/api/games/${gameId}/moves`).send({ from: 'e2', to: 'e4', expectedFen: initiale }),
      blancs.post(`/api/games/${gameId}/moves`).send({ from: 'd2', to: 'd4', expectedFen: initiale }),
    ]);
    expect(coups.map((coup) => coup.status).sort()).toEqual([200, 409]);
    expect((await jouer(noirs, gameId, 'e7', 'e5')).status).toBe(200);
    const obsolete = await blancs.post(`/api/games/${gameId}/moves`)
      .send({ from: 'g1', to: 'f3', expectedFen: initiale });
    expect(obsolete.status).toBe(409);
    expect(obsolete.body.error).toMatch(/position/i);
    expect(gameRepository.findById(gameId)!.moves).toBe(JSON.stringify([coups.find((coup) => coup.status === 200)!.body.moves[0], 'e5']));
  });

  it('ne termine la partie qu’une fois si un mat et un abandon arrivent ensemble', async () => {
    const { gameId, blancs, noirs } = await creerPartieEnCours(app);
    await jouer(blancs, gameId, 'f2', 'f3');
    await jouer(noirs, gameId, 'e7', 'e5');
    await jouer(blancs, gameId, 'g2', 'g4');
    const fen = gameRepository.findById(gameId)!.fen;
    const resultats = await Promise.all([
      noirs.post(`/api/games/${gameId}/moves`).send({ from: 'd8', to: 'h4', expectedFen: fen }),
      noirs.post(`/api/games/${gameId}/resign`),
    ]);
    expect(resultats.map((resultat) => resultat.status).sort()).toEqual([200, 409]);
    const gagnant = resultats.find((resultat) => resultat.status === 200)!;
    const etat = await blancs.get(`/api/games/${gameId}`);
    expect(etat.body.status).toBe(gagnant.body.status);
    expect(etat.body.endReason).toBe(gagnant.body.endReason);
    const historique = await blancs.get('/api/me/history');
    expect(historique.body.filter((partie: { gameId: string }) => partie.gameId === gameId)).toHaveLength(1);
  });

  it('décompte le temps du joueur au trait puis démarre la pendule adverse', async () => {
    const { gameId, blancs } = await creerPartieEnCours(app);
    db.prepare('UPDATE games SET white_clock_ms = 5000, turn_started_at = ? WHERE id = ?')
      .run(Date.now() - 1000, gameId);
    const coup = await jouer(blancs, gameId, 'e2', 'e4');
    expect(coup.status).toBe(200);
    expect(coup.body.clock.whiteMs).toBeGreaterThan(0);
    expect(coup.body.clock.whiteMs).toBeLessThanOrEqual(4000);
    expect(coup.body.clock.blackMs).toBeGreaterThan(299000);
    expect(coup.body.clock.running).toBe('black');
  });

  it('refuse un coup après expiration de la pendule, même sans connexion Socket.IO', async () => {
    const { gameId, blancs } = await creerPartieEnCours(app);
    db.prepare('UPDATE games SET white_clock_ms = 1000, turn_started_at = ? WHERE id = ?')
      .run(Date.now() - 2000, gameId);
    const coup = await jouer(blancs, gameId, 'e2', 'e4');
    expect(coup.status).toBe(409);
    const etat = await blancs.get(`/api/games/${gameId}`);
    expect(etat.body.status).toBe('BLACK_WON');
    expect(etat.body.endReason).toBe('TIMEOUT');
    expect(etat.body.moves).toEqual([]);
  });
});
