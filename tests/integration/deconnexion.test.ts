import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { io as clientIO, type Socket } from 'socket.io-client';
import { createApp } from '../../src/serveur';
import { attacherSocketIO } from '../../src/partie/socket';

describe('Déconnexion', () => {
  it('détruit la session et refuse ensuite son ancien cookie', async () => {
    const app = createApp();
    const navigateur = request.agent(app);
    const login = await navigateur.post('/api/dev/login').send({ username: 'deconnexion-test' });
    const cookie = login.headers['set-cookie'][0].split(';')[0];

    expect((await navigateur.get('/api/me')).status).toBe(200);
    const deconnexion = await navigateur.post('/api/logout');
    expect(deconnexion.status).toBe(204);
    expect(deconnexion.headers['set-cookie'][0]).toMatch(/jeu_session=;/);
    expect((await request(app).get('/api/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('ferme les sockets de la session sans fermer ceux d’une autre session', async () => {
    const app = createApp();
    const serveur = createServer(app);
    const io = attacherSocketIO(serveur, app, app.locals.sessionMiddleware);
    const sockets: Socket[] = [];
    try {
      await new Promise<void>((resolve) => serveur.listen(0, resolve));
      const adresse = serveur.address();
      if (!adresse || typeof adresse === 'string') throw new Error('Adresse HTTP indisponible');
      const url = `http://127.0.0.1:${adresse.port}`;
      const premier = request.agent(url);
      const autre = request.agent(url);
      const login = await premier.post('/api/dev/login').send({ username: 'deconnexion-socket' });
      const autreLogin = await autre.post('/api/dev/login').send({ username: 'autre-session' });
      const cookie = login.headers['set-cookie'][0].split(';')[0] as string;
      const autreCookie = autreLogin.headers['set-cookie'][0].split(';')[0] as string;
      for (const valeur of [cookie, cookie, autreCookie]) {
        const socket = clientIO(url, { forceNew: true, reconnection: false, extraHeaders: { Cookie: valeur } });
        sockets.push(socket);
        await new Promise<void>((resolve, reject) => {
          socket.once('connect', resolve);
          socket.once('connect_error', reject);
        });
      }
      const fermetures = sockets.slice(0, 2).map((socket) => new Promise<void>((resolve) => {
        socket.once('disconnect', () => resolve());
      }));
      expect((await premier.post('/api/logout')).status).toBe(204);
      await Promise.all(fermetures);
      expect(sockets[2].connected).toBe(true);
      expect((await autre.get('/api/me')).status).toBe(200);
    } finally {
      for (const socket of sockets) socket.disconnect();
      await new Promise<void>((resolve) => io.close(() => resolve()));
    }
  });
});
