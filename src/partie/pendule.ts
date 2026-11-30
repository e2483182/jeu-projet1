import type { GameRow } from '../repository/game';

export function etatPendule(game: GameRow, now = Date.now()) {
  const active = game.status === 'IN_PROGRESS' && game.turn_started_at !== null;
  const blancAuTrait = game.fen.split(' ')[1] === 'w';
  const ecoule = active ? Math.max(0, now - game.turn_started_at!) : 0;
  return {
    whiteMs: Math.max(0, game.white_clock_ms - (active && blancAuTrait ? ecoule : 0)),
    blackMs: Math.max(0, game.black_clock_ms - (active && !blancAuTrait ? ecoule : 0)),
    running: active ? (blancAuTrait ? 'white' as const : 'black' as const) : null,
    deadline: active
      ? game.turn_started_at! + (blancAuTrait ? game.white_clock_ms : game.black_clock_ms)
      : null,
  };
}
