import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/serveur';

describe('Connexion GitHub', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('redirige vers GitHub puis authentifie le joueur dans sa session', async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'client-test');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'secret-test');
    vi.stubEnv('GITHUB_CALLBACK_URL', 'http://localhost:3000/auth/github/callback');

    const fetchGithub = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token-test' }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 123, login: '<script>alert(1)</script>' }), { status: 200 }),
      );

    const navigateur = request.agent(createApp());
    const debut = await navigateur.get('/auth/github');

    expect(debut.status).toBe(302);
    const adresseGitHub = new URL(debut.headers.location);
    expect(adresseGitHub.origin).toBe('https://github.com');

    const etat = adresseGitHub.searchParams.get('state');
    expect(etat).toBeTruthy();

    const callback = await navigateur.get(
      `/auth/github/callback?code=code-test&state=${encodeURIComponent(etat!)}`,
    );

    expect(callback.status).toBe(302);
    expect(callback.headers.location).toBe('/');
    expect(fetchGithub).toHaveBeenNthCalledWith(
      2,
      'https://api.github.com/user',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer token-test' }),
      }),
    );

    const profil = await navigateur.get('/api/me');
    expect(profil.status).toBe(200);
    expect(profil.body.username).toBe('<script>alert(1)</script>');
  });

  it('refuse le profil d’un visiteur non connecté', async () => {
    const reponse = await request(createApp()).get('/api/me');

    expect(reponse.status).toBe(401);
    expect(reponse.body.error).toBe('Non authentifié');
  });

  it('conserve la session quand une nouvelle instance de l’application démarre', async () => {
    const login = await request(createApp()).post('/api/dev/login').send({ username: 'session-restart' });
    const cookie = login.headers['set-cookie'][0].split(';')[0];
    const profil = await request(createApp()).get('/api/me').set('Cookie', cookie);
    expect(profil.status).toBe(200);
    expect(profil.body.username).toBe('session-restart');
  });

  it('connecte un joueur en production HTTP locale avec une session persistante', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LOCAL_HTTP', '1');
    vi.stubEnv('GITHUB_CLIENT_ID', 'client-test');
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'secret-test');
    vi.stubEnv('GITHUB_CALLBACK_URL', 'http://localhost:3001/auth/github/callback');
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'token-test' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 456, login: 'joueur-local' }), { status: 200 }));

    const navigateur = request.agent(createApp());
    const debut = await navigateur.get('/auth/github');
    expect(debut.status).toBe(302);
    expect(debut.headers['set-cookie'][0]).not.toMatch(/;\s*Secure/i);
    const etat = new URL(debut.headers.location).searchParams.get('state');
    const callback = await navigateur.get(`/auth/github/callback?code=test&state=${etat}`);
    expect(callback.status).toBe(302);
    const profil = await navigateur.get('/api/me');
    expect(profil.status).toBe(200);
    expect(profil.body.username).toBe('joueur-local');
  });

  it('exige un cookie sécurisé en production hors mode HTTP local', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LOCAL_HTTP', '0');
    vi.stubEnv('GITHUB_CLIENT_ID', 'client-test');
    vi.stubEnv('GITHUB_CALLBACK_URL', 'http://localhost:3001/auth/github/callback');
    const reponse = await request(createApp()).get('/auth/github');
    expect(reponse.status).toBe(302);
    expect(reponse.headers['set-cookie']).toBeUndefined();
  });
});
