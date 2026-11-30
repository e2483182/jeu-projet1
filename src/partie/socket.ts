import type { Application, RequestHandler } from 'express';
import type { IncomingMessage, Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { Session } from 'express-session';
import { ErreurHttp } from '../erreurHttp';
import { resoudreEcheance } from './echeance';
import { etatPendule } from './pendule';
import { vuePartie } from './vue';
import { gameRepository, type GameRow } from '../repository/game';

export const DELAI_DECONNEXION_MS = 60_000;

interface SessionRequete extends IncomingMessage {
  session?: Session & { userId?: string };
}

interface PresenceEnAttente {
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
}

interface OptionsSocket {
  delaiDeconnexionMs?: number;
}

declare module 'socket.io' {
  interface SocketData {
    userId?: string;
  }
}

function estParticipant(userId: string, game: GameRow): boolean {
  return userId === game.white_player_id ||
    userId === game.black_player_id ||
    (game.status === 'WAITING' && userId === game.host_id);
}

function peutVoirPartie(userId: string | undefined, game: GameRow): boolean {
  return game.status !== 'WAITING' || (userId !== undefined && estParticipant(userId, game));
}

function etatPour(game: GameRow, userId: string | undefined) {
  return {
    ...vuePartie(game),
    code: game.status === 'WAITING' && userId !== undefined && userId === game.host_id
      ? game.code
      : null,
  };
}

export function attacherSocketIO(
  httpServer: HttpServer,
  app: Application,
  sessionMiddleware: RequestHandler,
  options: OptionsSocket = {},
): Server {
  const io = new Server(httpServer);
  const delaiDeconnexionMs = options.delaiDeconnexionMs ?? DELAI_DECONNEXION_MS;
  const socketsParPartie = new Map<string, Map<string, Set<string>>>();
  const spectateursParPartie = new Map<string, Set<string>>();
  const deconnexionsEnAttente = new Map<string, PresenceEnAttente>();
  const pendules = new Map<string, ReturnType<typeof setTimeout>>();
  const partiesParSocket = new Map<string, string>();

  app.locals.socketIO = io;
  app.locals.publierPartie = (gameId: string) => {
    const game = gameRepository.findById(gameId);
    if (!game) return;
    io.to(gameId).emit('partie:etat', vuePartie(game));
    programmerPendule(gameId);
    if (game.status === 'IN_PROGRESS') {
      for (const userId of [game.white_player_id, game.black_player_id]) {
        if (userId && !socketsParPartie.get(gameId)?.get(userId)?.size) {
          demarrerDelai(gameId, userId);
        }
      }
    }
  };
  io.engine.use(sessionMiddleware);

  function nombreSpectateurs(gameId: string): number {
    return spectateursParPartie.get(gameId)?.size ?? 0;
  }

  function notifierSpectateurs(gameId: string) {
    io.to(gameId).emit('partie:spectateurs', { count: nombreSpectateurs(gameId) });
  }

  function programmerPendule(gameId: string) {
    const precedent = pendules.get(gameId);
    if (precedent) clearTimeout(precedent);
    pendules.delete(gameId);
    const game = gameRepository.findById(gameId);
    if (!game) return;
    const deadline = etatPendule(game).deadline;
    if (deadline === null) return;
    const timer = setTimeout(() => {
      pendules.delete(gameId);
      try {
        const terminee = resoudreEcheance(gameId);
        if (terminee) io.to(gameId).emit('partie:etat', vuePartie(terminee));
        else programmerPendule(gameId);
      } catch (error) {
        console.error('Échec de la clôture après expiration de la pendule', error);
      }
    }, Math.max(0, deadline - Date.now()));
    timer.unref();
    pendules.set(gameId, timer);
  }

  function notifierPresence(gameId: string, userId: string, enLigne: boolean, deadline: number | null) {
    io.to(gameId).emit('partie:presence', {
      playerId: userId,
      online: enLigne,
      reconnectDeadline: deadline,
      remainingMs: deadline === null ? null : Math.max(0, deadline - Date.now()),
    });
  }

  function annulerDelai(gameId: string, userId: string): boolean {
    const cle = `${gameId}:${userId}`;
    const attente = deconnexionsEnAttente.get(cle);
    if (!attente) return false;
    clearTimeout(attente.timer);
    deconnexionsEnAttente.delete(cle);
    gameRepository.deleteDisconnectDeadline(gameId, userId);
    return true;
  }

  function demarrerDelai(gameId: string, userId: string, deadlineExistante?: number) {
    const cle = `${gameId}:${userId}`;
    if (deconnexionsEnAttente.has(cle)) return;

    const game = gameRepository.findById(gameId);
    if (!game || game.status !== 'IN_PROGRESS' || !estParticipant(userId, game)) return;

    const deadline = deadlineExistante ?? Date.now() + delaiDeconnexionMs;
    gameRepository.saveDisconnectDeadline(gameId, userId, deadline);
    const timer = setTimeout(() => {
      deconnexionsEnAttente.delete(cle);
      if (socketsParPartie.get(gameId)?.get(userId)?.size) return;

      try {
        const terminee = resoudreEcheance(gameId);
        if (terminee) {
          io.to(gameId).emit('partie:etat', vuePartie(terminee));
          notifierPresence(gameId, userId, false, null);
          programmerPendule(gameId);
        } else {
          demarrerDelai(gameId, userId, deadline);
        }
      } catch (error) {
        if (!(error instanceof ErreurHttp) || error.statusCode !== 409) {
          console.error('Échec de la clôture après déconnexion', error);
        }
      }
    }, Math.max(0, deadline - Date.now()));
    timer.unref();

    deconnexionsEnAttente.set(cle, { deadline, timer });
    notifierPresence(gameId, userId, false, deadline);
  }

  function retirerSocket(gameId: string, userId: string | undefined, socketId: string) {
    const spectateurs = spectateursParPartie.get(gameId);
    if (spectateurs?.delete(socketId)) {
      if (spectateurs.size === 0) spectateursParPartie.delete(gameId);
      notifierSpectateurs(gameId);
    }

    if (!userId) return;
    const joueurs = socketsParPartie.get(gameId);
    const sockets = joueurs?.get(userId);
    if (!joueurs || !sockets) return;

    sockets.delete(socketId);
    if (sockets.size > 0) return;

    joueurs.delete(userId);
    if (joueurs.size === 0) socketsParPartie.delete(gameId);

    const game = gameRepository.findById(gameId);
    if (!game || game.status !== 'IN_PROGRESS' || !estParticipant(userId, game)) return;

    demarrerDelai(gameId, userId);
  }

  io.use((socket, next) => {
    const userId = (socket.request as SessionRequete).session?.userId;
    if (!userId) return next(new Error('Non authentifié'));
    socket.data.userId = userId;
    next();
  });

  io.on('connection', (socket: Socket) => {
    socket.on('partie:rejoindre', async (gameId: unknown, repondre?: unknown) => {
      const confirmer = typeof repondre === 'function'
        ? repondre as (resultat: { error?: string }) => void
        : undefined;
      const userId = socket.data.userId;
      if (typeof gameId !== 'string' || !gameId) {
        confirmer?.({ error: 'Identifiant de partie invalide' });
        return;
      }

      const game = gameRepository.findById(gameId);
      if (!game) {
        confirmer?.({ error: 'Partie introuvable' });
        return;
      }
      if (!peutVoirPartie(userId, game)) {
        confirmer?.({ error: "Vous ne participez pas à cette partie" });
        return;
      }

      const terminee = resoudreEcheance(gameId);
      if (terminee) {
        io.to(gameId).emit('partie:etat', vuePartie(terminee));
        programmerPendule(gameId);
      }

      const partieActuelle = gameRepository.findById(gameId)!;

      const anciennePartie = partiesParSocket.get(socket.id);
      if (anciennePartie && anciennePartie !== gameId) {
        retirerSocket(anciennePartie, userId, socket.id);
        await socket.leave(anciennePartie);
      }

      await socket.join(gameId);
      partiesParSocket.set(socket.id, gameId);

      const participant = userId !== undefined && estParticipant(userId, partieActuelle);
      if (participant) {
        let joueurs = socketsParPartie.get(gameId);
        if (!joueurs) {
          joueurs = new Map();
          socketsParPartie.set(gameId, joueurs);
        }
        let sockets = joueurs.get(userId);
        if (!sockets) {
          sockets = new Set();
          joueurs.set(userId, sockets);
        }

        const reconnexion = annulerDelai(gameId, userId);
        const etaitDeconnecte = sockets.size === 0;
        sockets.add(socket.id);
        if (etaitDeconnecte && partieActuelle.status === 'IN_PROGRESS') {
          notifierPresence(gameId, userId, true, null);
        } else if (reconnexion) {
          notifierPresence(gameId, userId, true, null);
        }

        if (partieActuelle.status === 'IN_PROGRESS') {
          for (const joueurId of [partieActuelle.white_player_id, partieActuelle.black_player_id]) {
            if (joueurId && !socketsParPartie.get(gameId)?.get(joueurId)?.size) {
              demarrerDelai(gameId, joueurId);
            }
          }
        }
      } else if (partieActuelle.status !== 'WAITING') {
        let spectateurs = spectateursParPartie.get(gameId);
        if (!spectateurs) {
          spectateurs = new Set();
          spectateursParPartie.set(gameId, spectateurs);
        }
        spectateurs.add(socket.id);
        notifierSpectateurs(gameId);
      }

      socket.emit('partie:spectateurs', { count: nombreSpectateurs(gameId) });
      socket.emit('partie:etat', etatPour(partieActuelle, userId));
      for (const joueurId of [partieActuelle.white_player_id, partieActuelle.black_player_id]) {
        if (!joueurId || joueurId === userId) continue;
        const enLigne = Boolean(socketsParPartie.get(gameId)?.get(joueurId)?.size);
        const attente = deconnexionsEnAttente.get(`${gameId}:${joueurId}`);
        socket.emit('partie:presence', {
          playerId: joueurId,
          online: enLigne,
          reconnectDeadline: enLigne ? null : attente?.deadline ?? null,
          remainingMs: enLigne || !attente ? null : Math.max(0, attente.deadline - Date.now()),
        });
      }
      confirmer?.({});
    });

    for (const evenement of [
      'partie:coup',
      'partie:jouer',
      'partie:move',
      'partie:abandon',
      'partie:abandonner',
      'partie:resign',
    ]) {
      socket.on(evenement, (...argumentsRequete: unknown[]) => {
        const repondre = [...argumentsRequete].reverse()
          .find((argument) => typeof argument === 'function') as
          ((resultat: { error: string }) => void) | undefined;
        repondre?.({ error: 'Cette action doit être effectuée par HTTP' });
      });
    }

    socket.on('disconnect', () => {
      const gameId = partiesParSocket.get(socket.id);
      if (!gameId) return;
      partiesParSocket.delete(socket.id);
      retirerSocket(gameId, socket.data.userId, socket.id);
    });
  });

  for (const attente of gameRepository.pendingDisconnects()) {
    demarrerDelai(attente.game_id, attente.user_id, attente.deadline);
  }
  for (const partie of gameRepository.inProgress()) {
    for (const userId of [partie.white_player_id, partie.black_player_id]) {
      if (userId) demarrerDelai(partie.id, userId);
    }
    programmerPendule(partie.id);
  }

  httpServer.once('close', () => {
    for (const attente of deconnexionsEnAttente.values()) clearTimeout(attente.timer);
    deconnexionsEnAttente.clear();
    for (const timer of pendules.values()) clearTimeout(timer);
    pendules.clear();
    socketsParPartie.clear();
    spectateursParPartie.clear();
    partiesParSocket.clear();
    delete app.locals.socketIO;
    delete app.locals.publierPartie;
  });

  return io;
}

export function publierPartie(app: Application, gameId: string): void {
  const publier = app.locals.publierPartie as ((id: string) => void) | undefined;
  publier?.(gameId);
}
