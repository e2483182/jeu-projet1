import { describe, expect, it } from 'vitest';
import { extraireIdentifiantLienSpectateur } from '../../app/utils/lienSpectateur';

describe('Validation du lien spectateur', () => {
  const origine = 'https://echecs.example';
  const gameId = 'c2c50a17-94e0-4b99-8f20-65322d7a5907';

  it('extrait l’identifiant d’un lien de partie complet du même site', () => {
    expect(extraireIdentifiantLienSpectateur(`${origine}/partie/${gameId}`, origine)).toBe(gameId);
  });

  it.each([
    `https://autre-site.example/partie/${gameId}`,
    `${origine}/accueil`,
    `${origine}/partie/identifiant-invalide`,
    `${origine}/partie/${gameId}?autre=valeur`,
    `${origine}/partie/${gameId}#ancre`,
    'lien invalide',
  ])('refuse le lien invalide %s', (lien) => {
    expect(extraireIdentifiantLienSpectateur(lien, origine)).toBeNull();
  });
});
