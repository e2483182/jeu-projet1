import { db } from './db';

export interface GameRow {
  id: string;
  code: string;
  host_id: string;
  white_player_id: string | null;
  black_player_id: string | null;
  fen: string;
  moves: string; // JSON string Array
  status: string;
  end_reason: string | null;
  code_used: number;
  white_elo_before: number | null;
  black_elo_before: number | null;
  white_elo_after: number | null;
  black_elo_after: number | null;
  white_clock_ms: number;
  black_clock_ms: number;
  turn_started_at: number | null;
  created_at: string;
}

export const gameRepository = {
  create(game: { id: string; code: string; hostId: string; initialFen: string }): GameRow {
    // Les couleurs ne sont pas encore connues : elles sont tirées au sort
    // quand l'adversaire rejoint (voir joinGame ci-dessous).
    const stmt = db.prepare(`
      INSERT INTO games (id, code, host_id, fen, moves, status, code_used)
      VALUES (?, ?, ?, ?, '[]', 'WAITING', 0)
    `);
    stmt.run(game.id, game.code, game.hostId, game.initialFen);
    return this.findById(game.id)!;
  },

  findByCode(code: string): GameRow | undefined {
    const stmt = db.prepare('SELECT * FROM games WHERE code = ?');
    return stmt.get(code) as GameRow | undefined;
  },

  findById(id: string): GameRow | undefined {
    const stmt = db.prepare('SELECT * FROM games WHERE id = ?');
    return stmt.get(id) as GameRow | undefined;
  },

  saveDisconnectDeadline(gameId: string, userId: string, deadline: number): void {
    db.prepare(`
      INSERT INTO game_disconnects (game_id, user_id, deadline) VALUES (?, ?, ?)
      ON CONFLICT(game_id, user_id) DO NOTHING
    `).run(gameId, userId, deadline);
  },

  disconnectDeadline(gameId: string, userId: string): number | undefined {
    const row = db.prepare('SELECT deadline FROM game_disconnects WHERE game_id = ? AND user_id = ?')
      .get(gameId, userId) as { deadline: number } | undefined;
    return row?.deadline;
  },

  deleteDisconnectDeadline(gameId: string, userId: string): void {
    db.prepare('DELETE FROM game_disconnects WHERE game_id = ? AND user_id = ?').run(gameId, userId);
  },

  pendingDisconnects(): { game_id: string; user_id: string; deadline: number }[] {
    return db.prepare(`
      SELECT d.game_id, d.user_id, d.deadline
      FROM game_disconnects d JOIN games g ON g.id = d.game_id
      WHERE g.status = 'IN_PROGRESS'
      ORDER BY d.deadline, d.rowid
    `).all() as { game_id: string; user_id: string; deadline: number }[];
  },

  nextDisconnect(gameId: string): { user_id: string; deadline: number } | undefined {
    return db.prepare(`
      SELECT user_id, deadline FROM game_disconnects
      WHERE game_id = ? ORDER BY deadline, rowid LIMIT 1
    `).get(gameId) as { user_id: string; deadline: number } | undefined;
  },

  inProgress(): { id: string; white_player_id: string | null; black_player_id: string | null }[] {
    return db.prepare(`
      SELECT id, white_player_id, black_player_id FROM games WHERE status = 'IN_PROGRESS'
    `).all().map((row) => {
      if (typeof row.id !== 'string' ||
        (row.white_player_id !== null && typeof row.white_player_id !== 'string') ||
        (row.black_player_id !== null && typeof row.black_player_id !== 'string')) {
        throw new Error('Données invalides pour une partie en cours');
      }
      return {
        id: row.id,
        white_player_id: row.white_player_id,
        black_player_id: row.black_player_id,
      };
    });
  },

  clearDisconnectDeadlines(gameId: string): void {
    db.prepare('DELETE FROM game_disconnects WHERE game_id = ?').run(gameId);
  },

  joinGame(
    gameId: string,
    whitePlayerId: string,
    blackPlayerId: string,
    whiteElo: number,
    blackElo: number
  ): boolean {
    const stmt = db.prepare(`
      UPDATE games
      SET white_player_id = ?, black_player_id = ?,
          white_elo_before = ?, black_elo_before = ?,
          status = 'IN_PROGRESS', code_used = 1, turn_started_at = ?
      WHERE id = ? AND code_used = 0
    `);
    const resultat = stmt.run(whitePlayerId, blackPlayerId, whiteElo, blackElo, Date.now(), gameId);
    return Number(resultat.changes) > 0;
  },

  savePosition(gameId: string, expectedFen: string, fen: string, movesJson: string,
    whiteMs: number, blackMs: number, now: number): boolean {
    const stmt = db.prepare(`
      UPDATE games
      SET fen = ?, moves = ?, white_clock_ms = ?, black_clock_ms = ?, turn_started_at = ?
      WHERE id = ? AND status = 'IN_PROGRESS' AND fen = ?
    `);
    const resultat = stmt.run(fen, movesJson, whiteMs, blackMs, now, gameId, expectedFen);
    return Number(resultat.changes) > 0;
  },

  finish(fin: {
    gameId: string;
    fen: string;
    movesJson: string;
    status: string;
    endReason: string;
    whiteEloBefore: number;
    blackEloBefore: number;
    whiteEloAfter: number;
    blackEloAfter: number;
    whiteClockMs: number;
    blackClockMs: number;
  }): GameRow | undefined {
    const stmt = db.prepare(`
      UPDATE games
      SET fen = ?, moves = ?, status = ?, end_reason = ?,
          white_elo_before = ?, black_elo_before = ?,
          white_elo_after = ?, black_elo_after = ?,
          white_clock_ms = ?, black_clock_ms = ?, turn_started_at = NULL
      WHERE id = ? AND status = 'IN_PROGRESS'
    `);
    const resultat = stmt.run(
      fin.fen,
      fin.movesJson,
      fin.status,
      fin.endReason,
      fin.whiteEloBefore,
      fin.blackEloBefore,
      fin.whiteEloAfter,
      fin.blackEloAfter,
      fin.whiteClockMs,
      fin.blackClockMs,
      fin.gameId
    );
    if (Number(resultat.changes) === 0) return undefined;
    return this.findById(fin.gameId);
  },

  findFinishedByUserId(userId: string): GameRow[] {
    const stmt = db.prepare(`
      SELECT * FROM games
      WHERE (white_player_id = ? OR black_player_id = ?)
        AND status IN ('WHITE_WON', 'BLACK_WON', 'DRAW')
      ORDER BY created_at DESC, rowid DESC
    `);
    return stmt.all(userId, userId) as unknown as GameRow[];
  }
};