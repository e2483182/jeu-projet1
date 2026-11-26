import { Response } from 'express';

const connexions = new Map<string, Set<Response>>();

export function suivrePartie(gameId: string, res: Response): void {
  let abonnes = connexions.get(gameId);
  if (!abonnes) {
    abonnes = new Set();
    connexions.set(gameId, abonnes);
  }
  abonnes.add(res);

  const maintien = setInterval(() => res.write(': maintien\n\n'), 15000);
  res.on('close', () => {
    clearInterval(maintien);
    abonnes.delete(res);
    if (abonnes.size === 0) connexions.delete(gameId);
  });
}

export function notifierPartie(gameId: string): void {
  for (const res of connexions.get(gameId) ?? []) {
    res.write('event: changement\ndata: {}\n\n');
  }
}
