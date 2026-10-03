import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { emptyState, today } from "../src/lib/domain";
import {
  bankCallback,
  bankRoutes,
  type BankRouteEnv,
} from "../worker/bank/routes";
import { EnableBankingClient } from "../worker/bank/client";
import { BankRepository } from "../worker/bank/repository";
import { base64, encrypt, sha256 } from "../worker/bank/crypto";
import worker from "../worker/index";
// Exercise the production SQL against real SQLite, with atomic D1-style batches.
function sqliteD1(sqlite: DatabaseSync) {
  const prepare = (sql: string) => {
    let params: unknown[] = [];
    const statement = {
      bind(...values: unknown[]) {
        params = values;
        return statement;
      },
      async first() {
        return sqlite.prepare(sql).get(...(params as never[])) || null;
      },
      async all() {
        return {
          results: sqlite.prepare(sql).all(...(params as never[])),
          success: true,
          meta: {},
        };
      },
      async run() {
        const result = sqlite.prepare(sql).run(...(params as never[]));
        return { success: true, meta: { changes: Number(result.changes) } };
      },
    };
    return statement;
  };
  return {
    prepare,
    async batch(statements: { run: () => Promise<unknown> }[]) {
      sqlite.exec("BEGIN");
      try {
        const results = [];
        for (const s of statements) results.push(await s.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}
let sqlite: DatabaseSync, env: BankRouteEnv, pem: string;
const alice = { id: "alice", email: "alice@example.com" },
  bob = { id: "bob", email: "bob@example.com" };
const now = Math.floor(Date.now() / 1000),
  secret = base64(new Uint8Array(32).fill(9));
beforeAll(async () => {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  pem =
    "-----BEGIN PRIVATE KEY-----\n" +
    base64(
      new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
    ) +
    "\n-----END PRIVATE KEY-----";
});
beforeEach(async () => {
  sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync("migrations/0001_initial.sql", "utf8"));
  sqlite.exec(readFileSync("migrations/0002_bank_connections.sql", "utf8"));
  for (const user of [alice, bob]) {
    sqlite
      .prepare("INSERT INTO users VALUES (?,?,?,?,?)")
      .run(user.id, user.email, "hash", "salt", now);
    sqlite
      .prepare(
        "INSERT INTO finance_states(user_id,data,revision,updated_at) VALUES (?,?,0,?)",
      )
      .run(user.id, JSON.stringify(emptyState()), now);
    sqlite
      .prepare("INSERT INTO sessions VALUES (?,?,?)")
      .run(
        await sha256(user.id === "alice" ? "a".repeat(64) : "b".repeat(64)),
        user.id,
        now + 3600,
      );
  }
  env = {
    DB: sqliteD1(sqlite),
    ENABLE_BANKING_APP_ID: "app",
    ENABLE_BANKING_PRIVATE_KEY: pem,
    BANK_TOKEN_ENCRYPTION_KEY: secret,
    ENABLE_BANKING_ENVIRONMENT: "SANDBOX",
    ENABLE_BANKING_REDIRECT_URL: "https://finanx.test/api/bank/callback",
    BANK_ALLOWED_USER_IDS: "alice",
  };
});
afterEach(() => sqlite.close());
const request = (path: string, body?: unknown) =>
  new Request("https://finanx.test/api/bank/" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://finanx.test",
      Cookie: "__Host-finanx=" + "a".repeat(64),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
async function connection() {
  const encrypted = await encrypt(
    "external-session",
    secret,
    "alice:connection-a",
  );
  sqlite
    .prepare(
      "INSERT INTO bank_connections(id,user_id,aspsp_name,aspsp_country,session_encrypted,consent_expires_at,created_at) VALUES (?,?,?,?,?,?,?)",
    )
    .run(
      "connection-a",
      "alice",
      "Mock Bank",
      "ES",
      encrypted,
      new Date(Date.now() + 90 * 864e5).toISOString(),
      now,
    );
  sqlite
    .prepare(
      "INSERT INTO bank_account_links(id,user_id,connection_id,external_account_id,identity_hash,iban_masked,label,currency,created_at) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    .run(
      "link-a",
      "alice",
      "connection-a",
      "provider-uid",
      "identity",
      "ES•• 1234",
      "Cuenta corriente",
      "EUR",
      now,
    );
}
const fakeSession = (uid = "provider-uid") => ({
  session_id: "external-session",
  aspsp: { name: "Mock Bank", country: "ES" },
  accounts: [
    {
      uid,
      identification_hash: "stable-account",
      account_id: { iban: "ES1234567890123456789012" },
      currency: "EUR",
    },
  ],
  access: { valid_until: new Date(Date.now() + 90 * 864e5).toISOString() },
});
describe("Banking owner isolation and safe callbacks", () => {
  it("keeps banking disabled without server credentials and fails closed for unapproved users", async () => {
    const status = await bankRoutes(request("status"), { DB: env.DB }, alice);
    expect(await status.json()).toMatchObject({
      configured: false,
      allowed: false,
    });
    const transport = vi.fn();
    const response = await bankRoutes(
      request("aspsps"),
      env,
      bob,
      new EnableBankingClient(env, transport),
    );
    expect(response.status).toBe(403);
    expect(transport).not.toHaveBeenCalled();
  });
  it("does not expose another user’s connections, links or categorization rules", async () => {
    await connection();
    sqlite
      .prepare("INSERT INTO categorization_rules VALUES (?,?,?,?,?,?,?)")
      .run("r", "alice", "mercadona", "contains", "Alimentación", 1, now);
    expect(
      await (await bankRoutes(request("connections"), env, bob)).json(),
    ).toEqual({ connections: [] });
    expect(await (await bankRoutes(request("rules"), env, bob)).json()).toEqual(
      { rules: [] },
    );
    expect(
      (
        await bankRoutes(
          request("map", { linkId: "link-a", accountId: null }),
          env,
          bob,
        )
      ).status,
    ).toBe(404);
    await expect(
      new BankRepository(env.DB, "bob").connection("connection-a"),
    ).rejects.toMatchObject({ status: 404 });
  });
  it("requires a verified FinanX session at the actual Worker entry point", async () => {
    const r = await worker.fetch(
      new Request("https://finanx.test/api/bank/connections"),
      { ...env, ASSETS: {} as Fetcher },
    );
    expect(r.status).toBe(401);
  });
  it("rejects state mismatches before exchanging any code", async () => {
    const transport = vi.fn();
    const r = await bankCallback(
      new Request(
        "https://finanx.test/api/bank/callback?code=code&state=" +
          "a".repeat(43),
        { headers: { Cookie: "__Host-finanx-bank=" + "b".repeat(43) } },
      ),
      env,
      new EnableBankingClient(env, transport),
    );
    expect(r.status).toBe(400);
    expect(transport).not.toHaveBeenCalled();
  });
  it("accepts a Lax nonce on bank return without the Strict login cookie, and rejects replay", async () => {
    const state = "a".repeat(43);
    sqlite
      .prepare("INSERT INTO bank_oauth_states VALUES (?,?,?,?,?,?,?)")
      .run(
        await sha256(state),
        "alice",
        await sha256("a".repeat(64)),
        null,
        "Mock Bank",
        "ES",
        now + 600,
      );
    const transport = vi.fn().mockResolvedValue(Response.json(fakeSession()));
    const req = new Request(
      `https://finanx.test/api/bank/callback?state=${state}&code=valid-code`,
      { headers: { Cookie: "__Host-finanx-bank=" + state } },
    );
    const client = new EnableBankingClient(env, transport);
    expect((await bankCallback(req, env, client)).status).toBe(303);
    const repo = new BankRepository(env.DB, "alice");
    expect(await repo.connections()).toHaveLength(1);
    expect((await repo.links())[0].iban_masked).toBe(
      "ES•• •••• •••• •••• 9012",
    );
    expect((await repo.connections())[0].session_encrypted).not.toContain(
      "external-session",
    );
    await bankCallback(req, env, client);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it.each([null, { description: "Bank-specific metadata" }, ["Current account"]])("saves an authorized session with unused non-string details: %j", async (details) => {
    const state = "e".repeat(43);
    sqlite.prepare("INSERT INTO bank_oauth_states VALUES (?,?,?,?,?,?,?)").run(
      await sha256(state), "alice", await sha256("a".repeat(64)), null, "Mock Bank", "ES", now + 600,
    );
    const payload = fakeSession();
    const transport = vi.fn().mockResolvedValue(Response.json({ ...payload,
      accounts: payload.accounts.map(account => ({ ...account, details })),
    }));
    const response = await bankCallback(new Request(
      `https://finanx.test/proyecto/FinanX/api/bank/callback?state=${state}&code=valid`,
      { headers: { Cookie: "__Host-finanx-bank=" + state } },
    ), env, new EnableBankingClient(env, transport));
    expect(response.headers.get("Location")).toBe("/proyecto/FinanX/#banks");
    const repo = new BankRepository(env.DB, "alice");
    expect(await repo.connections()).toHaveLength(1);
    expect((await repo.links())[0]).toMatchObject({ external_account_id: "provider-uid", currency: "EUR" });
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("rejects authorization returned after logout", async () => {
    const state = "a".repeat(43);
    sqlite
      .prepare("INSERT INTO bank_oauth_states VALUES (?,?,?,?,?,?,?)")
      .run(
        await sha256(state),
        "alice",
        await sha256("a".repeat(64)),
        null,
        "Mock Bank",
        "ES",
        now + 600,
      );
    sqlite.prepare("DELETE FROM sessions WHERE user_id=?").run("alice");
    const transport = vi.fn();
    await bankCallback(
      new Request(
        `https://finanx.test/api/bank/callback?state=${state}&code=valid`,
        { headers: { Cookie: "__Host-finanx-bank=" + state } },
      ),
      env,
      new EnableBankingClient(env, transport),
    );
    expect(transport).not.toHaveBeenCalled();
  });
  it("reports response-format failures without logging banking values or callback credentials", async () => {
    const state = "d".repeat(43);
    sqlite.prepare("INSERT INTO bank_oauth_states VALUES (?,?,?,?,?,?,?)").run(
      await sha256(state), "alice", await sha256("a".repeat(64)), null, "Mock Bank", "ES", now + 600,
    );
    const malformed = { ...fakeSession(), access: { valid_until: "invalid-date" } };
    const transport = vi.fn().mockResolvedValue(Response.json(malformed));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await bankCallback(new Request(
        `https://finanx.test/proyecto/FinanX/api/bank/callback?state=${state}&code=secret-code`,
        { headers: { Cookie: "__Host-finanx-bank=" + state } },
      ), env, new EnableBankingClient(env, transport));
      expect(response.headers.get("Location")).toBe("/proyecto/FinanX/?bank_error=response_format#banks");
      expect(logged).toHaveBeenCalledWith("Bank callback failed", expect.objectContaining({ stage: "session", fields: [{ path: "access.valid_until", code: "invalid_format" }] }));
      const output = JSON.stringify(logged.mock.calls);
      for (const value of [state, "secret-code", "external-session", "ES1234567890123456789012", "invalid-date"]) expect(output).not.toContain(value);
      expect(await new BankRepository(env.DB, "alice").connections()).toHaveLength(0);
    } finally { logged.mockRestore(); }
  });
  it("renews in place and reuses account mapping despite changing session account uid", async () => {
    const transport = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          Response.json(
            fakeSession(
              transport.mock.calls.length === 1 ? "uid-first" : "uid-renewed",
            ),
          ),
        ),
      );
    const client = new EnableBankingClient(env, transport);
    for (const step of [1, 2]) {
      const state = String(step).repeat(43);
      const existing = (
        await new BankRepository(env.DB, "alice").connections()
      )[0];
      sqlite
        .prepare("INSERT INTO bank_oauth_states VALUES (?,?,?,?,?,?,?)")
        .run(
          await sha256(state),
          "alice",
          await sha256("a".repeat(64)),
          existing?.id || null,
          "Mock Bank",
          "ES",
          now + 600,
        );
      await bankCallback(
        new Request(
          `https://finanx.test/api/bank/callback?state=${state}&code=valid`,
          { headers: { Cookie: "__Host-finanx-bank=" + state } },
        ),
        env,
        client,
      );
      if (step === 1) {
        const links = await new BankRepository(env.DB, "alice").links();
        await bankRoutes(
          request("map", {
            linkId: links[0].id,
            create: {
              name: "Mi cuenta",
              automatic: false,
              opening: 10000,
              openingDate: "2026-01-01",
            },
          }),
          env,
          alice,
        );
      }
    }
    const repo = new BankRepository(env.DB, "alice");
    expect(await repo.connections()).toHaveLength(1);
    expect(await repo.links()).toHaveLength(1);
    expect((await repo.links())[0].external_account_id).toBe("uid-renewed");
    expect((await repo.links())[0].account_id).toBe(
      (await repo.snapshot()).state.accounts[0].id,
    );
  });
});
describe("Atomic sync and mapping with SQLite", () => {
  it("imports booked data and reconciles opening balance without doubling current balance", async () => {
    await connection();
    const mapped = await bankRoutes(
      request("map", {
        linkId: "link-a",
        create: {
          name: "Mi banco",
          automatic: true,
          opening: 0,
          openingDate: "2026-01-01",
        },
      }),
      env,
      alice,
    );
    expect(mapped.status).toBe(200);
    const transport = vi.fn(async (url: string) => {
      if (url.includes("/sessions/"))
        return Response.json({
          status: "AUTHORIZED",
          access: fakeSession().access,
        });
      if (url.includes("/balances"))
        return Response.json({
          balances: [
            {
              balance_type: "ITBD",
              balance_amount: { currency: "EUR", amount: "100.00" },
              reference_date: today(),
            },
          ],
        });
      return Response.json({
        transactions: [
          {
            entry_reference: "ref",
            status: "BOOK",
            credit_debit_indicator: "DBIT",
            transaction_amount: { amount: "10.00", currency: "EUR" },
            booking_date: today(),
            remittance_information: ["Compra"],
          },
        ],
        continuation_key: null,
      });
    });
    const synced = await bankRoutes(
      request("connections/connection-a/sync", {}),
      env,
      alice,
      new EnableBankingClient(env, transport as typeof fetch),
    );
    expect(synced.status).toBe(200);
    const data = (await synced.json()) as any;
    expect(data.imported).toBe(1);
    expect(data.state.accounts[0].opening).toBe(11000);
    expect(data.state.transactions[0].amount).toBe(1000);
    expect(data.state.transactions[0].needsReview).toBe(true);
    const before = transport.mock.calls.length;
    const again = await bankRoutes(
      request("connections/connection-a/sync", { automatic: true }),
      env,
      alice,
      new EnableBankingClient(env, transport as typeof fetch),
    );
    expect(await again.json()).toMatchObject({ skipped: true });
    expect(transport.mock.calls.length).toBe(before);
  });
  it("commits no partial financial data or sync checkpoint on a provider failure", async () => {
    await connection();
    await bankRoutes(
      request("map", {
        linkId: "link-a",
        create: {
          name: "Mi banco",
          automatic: false,
          opening: 0,
          openingDate: "2026-01-01",
        },
      }),
      env,
      alice,
    );
    const transport = vi.fn(async (url: string) =>
      url.includes("/sessions/")
        ? Response.json({ status: "AUTHORIZED", access: fakeSession().access })
        : Response.json({ error: "LIMIT" }, { status: 429 }),
    );
    const response = await bankRoutes(
      request("connections/connection-a/sync", {}),
      env,
      alice,
      new EnableBankingClient(env, transport as typeof fetch),
    );
    expect(response.status).toBe(502);
    const repo = new BankRepository(env.DB, "alice");
    expect((await repo.snapshot()).state.transactions).toHaveLength(0);
    expect((await repo.connection("connection-a")).last_synced_at).toBeNull();
  });
  it("rejects stale snapshots without applying dependent link writes", async () => {
    await connection();
    const repo = new BankRepository(env.DB, "alice");
    await repo.locked(async (lease) => {
      const snap = await repo.snapshot();
      sqlite
        .prepare("UPDATE finance_states SET revision=1 WHERE user_id=?")
        .run("alice");
      const dependent = env.DB.prepare(
        "UPDATE bank_account_links SET is_sync_enabled=1 WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
      ).bind("link-a", "alice", "alice", lease);
      await expect(
        repo.commit(snap.state, 0, lease, [dependent]),
      ).rejects.toMatchObject({ status: 409 });
      expect((await repo.links())[0].is_sync_enabled).toBe(0);
    });
  });
  it("prevents concurrent banking operations across connections for a user", async () => {
    const repo = new BankRepository(env.DB, "alice");
    await repo.locked(async () => {
      await expect(repo.locked(async () => true)).rejects.toMatchObject({
        status: 409,
      });
    });
  });
  it("disconnects without deleting accounts or transactions", async () => {
    await connection();
    await bankRoutes(
      request("map", {
        linkId: "link-a",
        create: {
          name: "Conservar",
          automatic: false,
          opening: 5000,
          openingDate: "2026-01-01",
        },
      }),
      env,
      alice,
    );
    const transport = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    const result = await bankRoutes(
      request("connections/connection-a/disconnect", {}),
      env,
      alice,
      new EnableBankingClient(env, transport),
    );
    expect(result.status).toBe(200);
    const repo = new BankRepository(env.DB, "alice");
    expect((await repo.connection("connection-a")).status).toBe("revoked");
    expect(
      (await repo.connection("connection-a")).session_encrypted,
    ).toBeNull();
    expect((await repo.snapshot()).state.accounts[0].name).toBe("Conservar");
    expect((await repo.links())[0].is_sync_enabled).toBe(0);
  });
  it("persists a custom category and rule only in the owner’s space", async () => {
    const state = emptyState();
    state.accounts.push({
      id: "a",
      name: "Cuenta",
      institution: "Banco",
      type: "checking",
      opening: 0,
      openingDate: "2026-01-01",
      color: "#123456",
    });
    state.transactions.push({
      id: "tx",
      accountId: "a",
      type: "expense",
      amount: 100,
      date: "2026-09-20",
      description: "Mercadona",
      category: "Otros",
      needsReview: true,
    });
    sqlite
      .prepare("UPDATE finance_states SET data=? WHERE user_id=?")
      .run(JSON.stringify(state), "alice");
    expect(
      (
        await bankRoutes(
          request("review", {
            id: "tx",
            category: "Alimentación",
            rule: { text: "mercadona" },
          }),
          env,
          bob,
        )
      ).status,
    ).toBe(404);
    const result = await bankRoutes(
      request("review", {
        id: "tx",
        category: "  Supermercado  especial  ",
        rule: { text: "mercadona", priority: 10 },
      }),
      env,
      alice,
    );
    expect(result.status).toBe(200);
    const repo = new BankRepository(env.DB, "alice");
    expect((await repo.snapshot()).state.transactions[0].needsReview).toBe(
      false,
    );
    expect(await repo.rules()).toHaveLength(1);
    expect((await repo.snapshot()).state.customCategories).toEqual([
      "Supermercado especial",
    ]);
    expect((await repo.snapshot()).state.transactions[0].category).toBe(
      "Supermercado especial",
    );
    expect((await repo.rules())[0].category).toBe("Supermercado especial");
    const repeat = await bankRoutes(
      request("review", { id: "tx", category: "SUPERMERCADO ESPECIAL" }),
      env,
      alice,
    );
    expect(repeat.status).toBe(200);
    expect((await repo.snapshot()).state.customCategories).toEqual([
      "Supermercado especial",
    ]);
    expect(
      (await new BankRepository(env.DB, "bob").snapshot()).state
        .customCategories,
    ).toBeUndefined();
    expect(await new BankRepository(env.DB, "bob").rules()).toHaveLength(0);
  });
});

describe("Editing categorization rules", () => {
  async function fixture() {
    const state = emptyState();
    state.accounts = ["a", "b"].map(id => ({ id, name: id, institution: "Banco", type: "checking" as const, opening: 0, openingDate: "2026-01-01", color: "#123456" }));
    state.transactions = ["Restaurante centro", "Restaurante premium", "Compra", "Restaurante traspaso"].map((description, i) => ({ id: `t${i}`, accountId: "a", amount: 100, date: "2026-10-03", description, category: i === 3 ? "Transferencia" : "Otros", type: i === 3 ? "transfer" as const : "expense" as const, toAccountId: i === 3 ? "b" : undefined, needsReview: false }));
    sqlite.prepare("UPDATE finance_states SET data=? WHERE user_id=?").run(JSON.stringify(state), alice.id);
    sqlite.prepare("INSERT INTO categorization_rules VALUES (?,?,?,?,?,?,?)").run("r", alice.id, "restaurante", "contains", "Otros", 0, now);
    sqlite.prepare("INSERT INTO categorization_rules VALUES (?,?,?,?,?,?,?)").run("specific", alice.id, "premium", "contains", "Trabajo", 10, now);
    const repo = new BankRepository(env.DB, alice.id);
    const previous = (await repo.rules()).find(r => r.id === "r")!;
    return { repo, previous, rule: { ...previous, category: "Comer fuera", priority: 2 } };
  }
  const patch = (body: unknown) => new Request(request("rules/r", body), { method: "PATCH" });

  it("updates the rule, registers its category, respects priority and leaves transfers intact", async () => {
    const { repo, previous, rule } = await fixture();
    const body = { previous, rule, applyExisting: true };
    expect((await bankRoutes(patch(body), env, bob)).status).toBe(404);
    const result = await bankRoutes(patch(body), env, alice);
    expect(result.status).toBe(200);
    expect((await result.json() as { updated: number }).updated).toBe(1);
    const saved = await repo.snapshot();
    expect(saved.state.transactions.map(t => t.category)).toEqual(["Comer fuera", "Otros", "Otros", "Transferencia"]);
    expect(saved.state.customCategories).toEqual(["Comer fuera"]);
    expect((await repo.rules()).find(r => r.id === "r")).toEqual(rule);
    expect(saved.revision).toBe(1);
    expect((await new BankRepository(env.DB, bob.id).snapshot()).state.customCategories).toBeUndefined();
    expect((await bankRoutes(patch(body), env, alice)).status).toBe(409);
    expect((await repo.snapshot()).revision).toBe(1);
  });

  it("can change every rule field without changing saved transactions", async () => {
    const { repo, previous, rule } = await fixture();
    const before = (await repo.snapshot()).state.transactions;
    const result = await bankRoutes(patch({ previous, rule: { ...rule, match_text: "  CAFÉ   CENTRAL ", match_type: "exact", priority: 8 }, applyExisting: false }), env, alice);
    expect(result.status).toBe(200);
    expect((await repo.snapshot()).state.transactions).toEqual(before);
    expect((await repo.rules()).find(r => r.id === "r")).toMatchObject({ match_text: "cafe central", match_type: "exact", priority: 8, category: "Comer fuera" });
  });

  it("rolls back both history and custom categories when the rule write fails", async () => {
    const { repo, previous, rule } = await fixture();
    const before = await repo.snapshot();
    sqlite.exec("CREATE TRIGGER fail_rule_update BEFORE UPDATE ON categorization_rules BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await bankRoutes(patch({ previous, rule, applyExisting: true }), env, alice)).status).toBe(502);
      expect(await repo.snapshot()).toEqual(before);
      expect((await repo.rules()).find(r => r.id === "r")).toEqual(previous);
    } finally { logged.mockRestore(); }
  });
});
