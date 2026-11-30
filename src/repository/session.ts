import session from 'express-session';
import { db } from './db';

export class SQLiteSessionStore extends session.Store {
  get(sid: string, callback: (error: Error | null, data?: session.SessionData | null) => void): void {
    try {
      const row = db.prepare('SELECT data, expires_at FROM sessions WHERE sid = ?').get(sid) as
        { data: string; expires_at: number } | undefined;
      if (!row) {
        callback(null, null);
      } else if (row.expires_at <= Date.now()) {
        db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
        callback(null, null);
      } else {
        callback(null, JSON.parse(row.data) as session.SessionData);
      }
    } catch (error) {
      callback(error instanceof Error ? error : new Error(String(error)));
    }
  }

  set(sid: string, data: session.SessionData, callback?: (error?: Error) => void): void {
    try {
      const expiresAt = data.cookie.expires ? new Date(data.cookie.expires).getTime() : Date.now() + 86400000;
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
      db.prepare(`
        INSERT INTO sessions (sid, data, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at
      `).run(sid, JSON.stringify(data), expiresAt);
      callback?.();
    } catch (error) {
      const erreur = error instanceof Error ? error : new Error(String(error));
      if (callback) callback(erreur);
      else this.emit('error', erreur);
    }
  }

  destroy(sid: string, callback?: (error?: Error) => void): void {
    try {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      callback?.();
    } catch (error) {
      const erreur = error instanceof Error ? error : new Error(String(error));
      if (callback) callback(erreur);
      else this.emit('error', erreur);
    }
  }
}
