import { gameRepository, type GameRow } from '../repository/game';
import { cloturerPartie } from './cloture';
import { etatPendule } from './pendule';

export function resoudreEcheance(gameId: string, now = Date.now()): GameRow | null {
  const game = gameRepository.findById(gameId);
  if (!game || game.status !== 'IN_PROGRESS') return null;

  const pendule = etatPendule(game, now);
  const deconnexion = gameRepository.nextDisconnect(gameId);
  const echeancePendule = pendule.deadline ?? Infinity;
  const echeanceDeconnexion = deconnexion?.deadline ?? Infinity;
  if (Math.min(echeancePendule, echeanceDeconnexion) > now) return null;

  const tempsEpuise = echeancePendule <= echeanceDeconnexion;
  const perdantBlanc = tempsEpuise
    ? pendule.running === 'white'
    : deconnexion!.user_id === game.white_player_id;
  return cloturerPartie(gameId, {
    status: perdantBlanc ? 'BLACK_WON' : 'WHITE_WON',
    endReason: tempsEpuise ? 'TIMEOUT' : 'DISCONNECTION',
    fen: game.fen,
    moves: JSON.parse(game.moves) as string[],
    expectedFen: game.fen,
  });
}
