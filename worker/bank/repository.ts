import { stateSchema, type FinanceState } from "../../src/lib/domain";
import type { CategorizationRule } from "../../src/lib/banking";
export interface Connection {
  id: string;
  user_id: string;
  aspsp_name: string;
  aspsp_country: string;
  session_encrypted: string | null;
  consent_expires_at: string;
  last_synced_at: string | null;
  last_attempt_at: number | null;
  last_sync_error: string | null;
  status: string;
}
export interface Link {
  id: string;
  user_id: string;
  connection_id: string;
  account_id: string | null;
  external_account_id: string;
  identity_hash: string;
  iban_hash: string | null;
  iban_masked: string | null;
  label: string;
  currency: string;
  is_sync_enabled: number;
  initialize_balance: number;
  available: number;
}
export class BankError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
// Each method scopes data using a user id derived from a verified FinanX session.
export class BankRepository {
  constructor(
    readonly db: D1Database,
    readonly userId: string,
  ) {}
  async connections() {
    return (
      await this.db
        .prepare(
          "SELECT * FROM bank_connections WHERE user_id=? ORDER BY created_at DESC",
        )
        .bind(this.userId)
        .all<Connection>()
    ).results;
  }
  async connection(id: string) {
    const row = await this.db
      .prepare("SELECT * FROM bank_connections WHERE id=? AND user_id=?")
      .bind(id, this.userId)
      .first<Connection>();
    if (!row) throw new BankError("Conexión no encontrada.", 404);
    return row;
  }
  async links() {
    return (
      await this.db
        .prepare("SELECT * FROM bank_account_links WHERE user_id=?")
        .bind(this.userId)
        .all<Link>()
    ).results;
  }
  async rules() {
    return (
      await this.db
        .prepare(
          "SELECT id,match_text,match_type,category,priority FROM categorization_rules WHERE user_id=? ORDER BY priority DESC,id",
        )
        .bind(this.userId)
        .all<CategorizationRule>()
    ).results;
  }
  async snapshot() {
    const row = await this.db
      .prepare("SELECT data,revision FROM finance_states WHERE user_id=?")
      .bind(this.userId)
      .first<{ data: string; revision: number }>();
    if (!row) throw new BankError("Espacio financiero no encontrado.", 404);
    return {
      state: stateSchema.parse(JSON.parse(row.data)),
      revision: row.revision,
    };
  }
  async locked<T>(fn: (lease: string) => Promise<T>) {
    const lease = crypto.randomUUID(),
      now = Math.floor(Date.now() / 1000);
    const row = await this.db
      .prepare(
        "INSERT INTO bank_sync_locks(user_id,owner,expires_at) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET owner=excluded.owner,expires_at=excluded.expires_at WHERE bank_sync_locks.expires_at<? RETURNING owner",
      )
      .bind(this.userId, lease, now + 600, now)
      .first<{ owner: string }>();
    if (row?.owner !== lease)
      throw new BankError(
        "Ya hay una operación bancaria en curso. Espera a que termine.",
        409,
      );
    try {
      return await fn(lease);
    } finally {
      await this.db
        .prepare("DELETE FROM bank_sync_locks WHERE user_id=? AND owner=?")
        .bind(this.userId, lease)
        .run();
    }
  }
  async commit(
    state: FinanceState,
    revision: number,
    token: string,
    statements: D1PreparedStatement[] = [],
  ) {
    const parsed = stateSchema.parse(state);
    const results = await this.db.batch([
      this.db
        .prepare(
          "UPDATE finance_states SET data=?,revision=revision+1,updated_at=?,last_write_token=? WHERE user_id=? AND revision=? AND EXISTS(SELECT 1 FROM bank_sync_locks WHERE user_id=? AND owner=? AND expires_at>?)",
        )
        .bind(
          JSON.stringify(parsed),
          Math.floor(Date.now() / 1000),
          token,
          this.userId,
          revision,
          this.userId,
          token,
          Math.floor(Date.now() / 1000),
        ),
      ...statements,
    ]);
    if (results[0].meta.changes !== 1)
      throw new BankError(
        "Tus datos cambiaron durante la operación. Actualiza la pantalla y vuelve a intentarlo; no se ha sobrescrito nada.",
        409,
      );
    return { state: parsed, revision: revision + 1 };
  }
  guard(token: string) {
    return this.db
      .prepare(
        "SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?",
      )
      .bind(this.userId, token);
  }
}
