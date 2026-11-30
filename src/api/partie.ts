import { Router, Request, Response } from 'express';
import { gameRepository, type GameRow } from '../repository/game';
import { vuePartie } from '../partie/vue';
import { Chess } from 'chess.js';
import crypto from 'node:crypto';

export const roomRouter = Router();

roomRouter.post('/api/rooms/create', (req: Request, res: Response) => {
  const userId = req.session?.userId;
  if (!userId) return res.status(401).json({ error: 'Non authentifié' });

  // Génération d'un code unique à 6 caractères
  const code = crypto.randomBytes(3).toString('hex').toUpperCase();
  const initialFen = new Chess().fen();

  const game = gameRepository.create({
    id: crypto.randomUUID(),
    code,
    hostId: userId,
    initialFen
  });


  res.status(201).json({ gameId: game.id, code: game.code });
});

function estParticipant(userId: string, game: GameRow): boolean {
  return userId === game.white_player_id ||
    userId === game.black_player_id ||
    (game.status === 'WAITING' && userId === game.host_id);
}

function peutVoirPartie(userId: string | undefined, game: GameRow): boolean {
  return game.status !== 'WAITING' || (userId !== undefined && estParticipant(userId, game));
}

roomRouter.get('/api/games/:id', (req: Request, res: Response) => {
  const userId = req.session?.userId;

  const game = gameRepository.findById(req.params.id);
  if (!game) return res.status(404).json({ error: 'Partie introuvable' });

  if (!peutVoirPartie(userId, game)) {
    if (!userId) return res.status(401).json({ error: 'Non authentifié' });
    return res.status(403).json({ error: "Vous ne participez pas à cette partie" });
  }

  res.json({
    ...vuePartie(game),
    code: game.status === 'WAITING' && userId === game.host_id ? game.code : null,
  });
});