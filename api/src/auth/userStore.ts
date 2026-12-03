import sql from 'mssql';
import type { SessionUser } from './session.js';

/** Keeps intellidoc.app_user (migration 0008) up to date: one row per person, keyed by their Entra object id. */
export interface UserDirectory { record(user: SessionUser): Promise<void> }

export class MssqlUserDirectory implements UserDirectory {
  constructor(private readonly pool: sql.ConnectionPool) {}

  /** Adds the person, or refreshes their e-mail address, name, roles and last-seen time. Safe to call from two requests at once. */
  async record(user: SessionUser): Promise<void> {
    if (!user.id) return;
    const run = async (): Promise<void> => {
      await this.pool.request()
        .input('id', sql.NVarChar(100), user.id).input('email', sql.NVarChar(320), user.email || user.name).input('name', sql.NVarChar(200), user.name || user.email)
        .input('roles', sql.NVarChar(200), user.roles.join(',').slice(0, 200))
        .query(`UPDATE intellidoc.app_user SET email = @email, display_name = @name, roles = @roles, last_seen_at = SYSUTCDATETIME() WHERE entra_object_id = @id;
                IF @@ROWCOUNT = 0 INSERT INTO intellidoc.app_user (entra_object_id, email, display_name, roles) VALUES (@id, @email, @name, @roles);`);
    };
    try { await run(); } catch (e) {
      // two requests inserting the same new person: the second one now finds the row and updates it
      if ((e as { number?: number }).number === 2627 || (e as { number?: number }).number === 2601) await run(); else throw e;
    }
  }
}

/** For tests and the stub server. */
export class MemoryUserDirectory implements UserDirectory {
  readonly users = new Map<string, { email: string; name: string; roles: string[]; seen: number }>();
  calls = 0;
  async record(user: SessionUser): Promise<void> { this.calls++; this.users.set(user.id, { email: user.email, name: user.name, roles: user.roles, seen: Date.now() }); }
}
