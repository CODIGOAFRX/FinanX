import { z } from "zod";
import { appBase, appUrl } from "../paths";
import { addDays, parseISO } from "date-fns";
import {
  balance,
  rememberCategory,
  resolveCategory,
  iso,
  parseDate,
  parseMoney,
  today,
  type Account,
} from "../../src/lib/domain";
import {
  categoryFor,
  applyEditedCategoryRule,
  connectionStatus,
  mergeBankTransactions,
  normalize,
  syncWindow,
  type BankImportRow,
} from "../../src/lib/banking";
import { EnableBankingClient, BankProviderError, type BankEnv } from "./client";
import {
  decrypt,
  encrypt,
  identityHash,
  maskIban,
  randomToken,
  sha256,
} from "./crypto";
import {
  BankError,
  BankRepository,
  type Connection,
  type Link,
} from "./repository";
export interface BankRouteEnv extends BankEnv {
  DB: D1Database;
}
type User = { id: string; email: string };
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const json = (
  data: unknown,
  status = 200,
  extra: Record<string, string> = {},
) => Response.json(data, { status, headers: { ...headers, ...extra } });
export function bankConfigured(env: BankEnv) {
  return Boolean(
    env.ENABLE_BANKING_APP_ID &&
    env.ENABLE_BANKING_PRIVATE_KEY &&
    env.ENABLE_BANKING_REDIRECT_URL &&
    env.BANK_TOKEN_ENCRYPTION_KEY &&
    ["SANDBOX", "PRODUCTION"].includes(env.ENABLE_BANKING_ENVIRONMENT || ""),
  );
}
export function bankAllowed(env: BankEnv, id: string) {
  return (env.BANK_ALLOWED_USER_IDS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .includes(id);
}
function requireEnabled(env: BankEnv, id: string) {
  if (!bankAllowed(env, id))
    throw new BankError(
      "La conexión bancaria está reservada al titular autorizado de esta aplicación.",
      403,
    );
  if (!bankConfigured(env))
    throw new BankError(
      "Falta activar Enable Banking en el servidor. La importación CSV sigue disponible.",
      503,
    );
}
const nonceCookieName = (req: Request) =>
  new URL(req.url).protocol === "https:"
    ? "__Host-finanx-bank"
    : "finanx_bank_local";
function nonceCookie(req: Request, nonce: string, age = 600) {
  return `${nonceCookieName(req)}=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
}
function readCookie(req: Request, name: string) {
  return (
    req.headers
      .get("Cookie")
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(name + "="))
      ?.slice(name.length + 1) || ""
  );
}
function redirect(req: Request, message?: string) {
  return new Response(null, {
    status: 303,
    headers: {
      ...headers,
      Location: `${appBase(req)}/${message ? "?bank_error=" + encodeURIComponent(message) : ""}#banks`,
      "Set-Cookie": nonceCookie(req, "", 0),
    },
  });
}
function safeProviderMessage(e: unknown) {
  if (e instanceof BankProviderError) {
    if (e.status === 429)
      return "El banco ha limitado las consultas. Espera antes de volver a sincronizar.";
    if (e.status === 401 || e.status === 403)
      return "El proveedor no permite acceder a esta sesión. Revisa su activación o renueva el consentimiento.";
    if (e.status === 404)
      return "La sesión bancaria ya no está disponible. Renueva la conexión.";
  }
  return "No se pudo completar la consulta bancaria. Tus datos guardados se conservan. Inténtalo de nuevo.";
}
async function readBody(req: Request) {
  if (Number(req.headers.get("content-length") || 0) > 20000)
    throw new BankError("Petición demasiado grande.", 413);
  let raw = "",
    size = 0;
  const reader = req.body?.getReader(),
    decoder = new TextDecoder();
  if (reader)
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 20000) {
        await reader.cancel();
        throw new BankError("Petición demasiado grande.", 413);
      }
      raw += decoder.decode(part.value, { stream: true });
    }
  raw += decoder.decode();
  try {
    return JSON.parse(raw || "{}");
  } catch {
    throw new BankError("Petición no válida.");
  }
}

export async function bankCallback(
  req: Request,
  env: BankRouteEnv,
  client = new EnableBankingClient(env),
) {
  const url = new URL(req.url),
    nonce = url.searchParams.get("state") || "",
    cookie = readCookie(req, nonceCookieName(req));
  if (!/^[\w-]{43}$/.test(nonce) || cookie !== nonce)
    return json(
      {
        error:
          "La autorización no coincide con este navegador o ha caducado. Vuelve a iniciarla desde FinanX.",
      },
      400,
    );
  const hash = await sha256(nonce),
    now = Math.floor(Date.now() / 1000);
  const flow = await env.DB.prepare(
    "SELECT o.* FROM bank_oauth_states o JOIN sessions s ON s.token_hash=o.session_token_hash AND s.user_id=o.user_id WHERE o.state_hash=? AND o.expires_at>? AND s.expires_at>?",
  )
    .bind(hash, now, now)
    .first<{
      user_id: string;
      aspsp_name: string;
      aspsp_country: string;
      connection_id: string | null;
    }>();
  if (!flow) return redirect(req, "expired");
  let stage = "access";
  try {
    requireEnabled(env, flow.user_id);
    const repo = new BankRepository(env.DB, flow.user_id);
    return await repo.locked(async () => {
      const consumed = await env.DB.prepare(
        "DELETE FROM bank_oauth_states WHERE state_hash=? AND user_id=? RETURNING user_id",
      )
        .bind(hash, flow.user_id)
        .first();
      if (!consumed) return redirect(req, "expired");
      if (url.searchParams.has("error")) return redirect(req, "cancelled");
      const code = url.searchParams.get("code");
      if (!code || code.length > 4096) return redirect(req, "invalid");
      stage = "session";
      const session = await client.createSession(code);
      if (
        session.aspsp.name !== flow.aspsp_name ||
        session.aspsp.country !== flow.aspsp_country
      ) {
        await client.revokeSession(session.session_id).catch(() => {});
        return redirect(req, "invalid");
      }
      const usable = session.accounts.filter(
        (a) => a.uid && a.currency === "EUR",
      );
      if (!usable.length) {
        await client.revokeSession(session.session_id).catch(() => {});
        return redirect(req, "no_accounts");
      }
      const id = flow.connection_id || crypto.randomUUID(),
        secret = env.BANK_TOKEN_ENCRYPTION_KEY!;
      stage = "encryption";
      const encrypted = await encrypt(
        session.session_id,
        secret,
        flow.user_id + ":" + id,
      );
      stage = "accounts";
      const statements: D1PreparedStatement[] = [];
      if (flow.connection_id) {
        await repo.connection(id);
        statements.push(
          env.DB.prepare(
            "UPDATE bank_connections SET session_encrypted=?,consent_expires_at=?,status='active',last_sync_error=NULL,last_attempt_at=NULL WHERE id=? AND user_id=?",
          ).bind(encrypted, session.access.valid_until, id, flow.user_id),
        );
        statements.push(
          env.DB.prepare(
            "UPDATE bank_account_links SET is_sync_enabled=0,available=0 WHERE connection_id=? AND user_id=?",
          ).bind(id, flow.user_id),
        );
      } else
        statements.push(
          env.DB.prepare(
            "INSERT INTO bank_connections(id,user_id,aspsp_name,aspsp_country,session_encrypted,consent_expires_at,created_at) VALUES (?,?,?,?,?,?,?)",
          ).bind(
            id,
            flow.user_id,
            flow.aspsp_name,
            flow.aspsp_country,
            encrypted,
            session.access.valid_until,
            now,
          ),
        );
      for (const a of usable) {
        const identity = await identityHash(a.identification_hash, secret),
          iban = a.account_id?.iban?.replace(/\s/g, "").toUpperCase();
        statements.push(
          env.DB.prepare(
            "INSERT INTO bank_account_links(id,user_id,connection_id,external_account_id,identity_hash,iban_hash,iban_masked,label,currency,created_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(user_id,connection_id,identity_hash) DO UPDATE SET external_account_id=excluded.external_account_id,iban_hash=excluded.iban_hash,iban_masked=excluded.iban_masked,available=1,is_sync_enabled=CASE WHEN bank_account_links.account_id IS NOT NULL THEN 1 ELSE 0 END",
          ).bind(
            crypto.randomUUID(),
            flow.user_id,
            id,
            a.uid!,
            identity,
            iban ? await identityHash(iban, secret) : null,
            maskIban(iban),
            (a.product || "Cuenta bancaria").slice(0, 120),
            a.currency,
            now,
          ),
        );
      }
      try {
        stage = "storage";
        await env.DB.batch(statements);
      } catch {
        await client.revokeSession(session.session_id).catch(() => {});
        throw new BankError(
          "No se pudo guardar la conexión. Vuelve a intentarlo.",
          409,
        );
      }
      return redirect(req);
    });
  } catch (error) {
    // No callback codes, cookies, account values, or provider payloads in logs.
    console.error("Bank callback failed", {
      stage,
      type: error instanceof Error ? error.name : "unknown",
      providerStatus: error instanceof BankProviderError ? error.status : undefined,
      providerCode: error instanceof BankProviderError && /^[A-Z_]+$/.test(error.code) ? error.code : undefined,
      fields: error instanceof z.ZodError ? error.issues.map(issue => ({ path: issue.path.join("."), code: issue.code })) : undefined,
    });
    return redirect(req, error instanceof z.ZodError ? "response_format" : error instanceof BankProviderError ? "provider_session" : stage === "storage" ? "storage" : "failed");
  }
}

async function syncConnection(
  repo: BankRepository,
  env: BankRouteEnv,
  connection: Connection,
  automatic: boolean,
  client: EnableBankingClient,
) {
  return repo.locked(async (lease) => {
    connection = await repo.connection(connection.id);
    const now = Math.floor(Date.now() / 1000),
      status = connectionStatus(
        connection.status,
        connection.consent_expires_at,
      );
    if (
      ["expired", "revoked"].includes(status) ||
      !connection.session_encrypted
    )
      throw new BankError(
        "Renueva el consentimiento antes de sincronizar.",
        409,
      );
    if (
      connection.last_attempt_at &&
      now - connection.last_attempt_at < (automatic ? 3600 : 60)
    )
      return {
        skipped: true,
        message:
          "Ya se ha consultado recientemente. Espera antes de volver a sincronizar.",
      };
    const allLinks = await repo.links(),
      links = allLinks.filter(
        (l) =>
          l.connection_id === connection.id &&
          l.account_id &&
          l.is_sync_enabled,
      );
    if (!links.length)
      return {
        skipped: true,
        message: "Asocia al menos una cuenta para sincronizar.",
      };
    await env.DB.prepare(
      "UPDATE bank_connections SET last_attempt_at=? WHERE id=? AND user_id=?",
    )
      .bind(now, connection.id, repo.userId)
      .run();
    try {
      const sessionId = await decrypt(
        connection.session_encrypted,
        env.BANK_TOKEN_ENCRYPTION_KEY!,
        repo.userId + ":" + connection.id,
      );
      const session = await client.getSession(sessionId);
      if (session.status !== "AUTHORIZED") {
        await env.DB.prepare(
          "UPDATE bank_connections SET status='expired' WHERE id=? AND user_id=?",
        )
          .bind(connection.id, repo.userId)
          .run();
        throw new BankError(
          "El consentimiento ha caducado o se ha revocado. Vuelve a conectar el banco.",
          409,
        );
      }
      const { state, revision } = await repo.snapshot(),
        rows: BankImportRow[] = [],
        asOf = today(),
        window = syncWindow(connection.last_synced_at, asOf);
      const initialBalances = new Map<
        string,
        { amount: number; date: string }
      >();
      for (const link of links) {
        if (!state.accounts.some((a) => a.id === link.account_id))
          throw new BankError(
            "Una cuenta asociada ya no existe. Revisa el mapeo.",
            409,
          );
        // Unmapped/new accounts always need a complete initial window, even after another link synced.
        const range = link.initialize_balance ? syncWindow(null, asOf) : window;
        const txs = await client.getTransactions(
          link.external_account_id,
          range.from,
          range.to,
        );
        for (const raw of txs) {
          const counterIban = (
            raw.credit_debit_indicator === "CRDT"
              ? raw.debtor_account?.iban
              : raw.creditor_account?.iban
          )
            ?.replace(/\s/g, "")
            .toUpperCase();
          const counterHash = counterIban
            ? await identityHash(counterIban, env.BANK_TOKEN_ENCRYPTION_KEY!)
            : null;
          const other = counterHash
            ? allLinks.find(
                (l) =>
                  l.is_sync_enabled &&
                  l.account_id &&
                  l.iban_hash === counterHash,
              )
            : undefined;
          rows.push({
            raw,
            accountId: link.account_id!,
            counterpartyAccountId: other?.account_id || undefined,
            externalId: raw.entry_reference
              ? link.account_id +
                ":" +
                (await sha256(link.identity_hash + "|" + raw.entry_reference))
              : undefined,
          });
        }
        if (link.initialize_balance) {
          const balances = await client.getBalances(link.external_account_id);
          const booked = balances
            .filter(
              (b) =>
                ["ITBD", "CLBD"].includes(b.balance_type) &&
                b.balance_amount.currency === "EUR",
            )
            .sort((a, b) =>
              (b.reference_date || "").localeCompare(a.reference_date || ""),
            )[0];
          if (!booked)
            throw new BankError(
              "El banco no devuelve un saldo contabilizado. Desasocia la cuenta y vuelve a asociarla indicando un saldo inicial manual.",
              422,
            );
          const date = parseDate(booked.reference_date || asOf);
          if (date > asOf || date < range.from)
            throw new BankError(
              "La fecha del saldo bancario no permite calcular un saldo inicial fiable.",
              422,
            );
          initialBalances.set(link.account_id!, {
            amount: parseMoney(booked.balance_amount.amount),
            date,
          });
        }
      }
      const merged = mergeBankTransactions(
        state.transactions,
        rows,
        await repo.rules(),
        connection.id,
      );
      // Invalid/unsupported entries must not advance the overlap window and be lost forever.
      if (merged.result.errors.length)
        throw new BankError(
          merged.result.errors.join(" ") +
            " No se han aplicado cambios; revisa el CSV o el banco.",
          422,
        );
      const accounts = state.accounts.map((a) => {
        const initial = initialBalances.get(a.id);
        if (!initial) return a;
        const base = { ...a, opening: 0 };
        return {
          ...a,
          opening:
            initial.amount - balance(base, merged.transactions, initial.date),
        };
      });
      const statements = links
        .filter((l) => l.initialize_balance)
        .map((l) =>
          env.DB.prepare(
            "UPDATE bank_account_links SET initialize_balance=0 WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
          ).bind(l.id, repo.userId, repo.userId, lease),
        );
      statements.push(
        env.DB.prepare(
          "UPDATE bank_connections SET last_synced_at=?,last_sync_error=NULL,status='active',consent_expires_at=? WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
        ).bind(
          new Date().toISOString(),
          session.access.valid_until,
          connection.id,
          repo.userId,
          repo.userId,
          lease,
        ),
      );
      const updated = await repo.commit(
        { ...state, accounts, transactions: merged.transactions },
        revision,
        lease,
        statements,
      );
      return { ...merged.result, ...updated };
    } catch (e) {
      const message =
        e instanceof BankError ? e.message : safeProviderMessage(e);
      await env.DB.prepare(
        "UPDATE bank_connections SET last_sync_error=?,status=CASE WHEN status='expired' THEN status ELSE 'error' END WHERE id=? AND user_id=?",
      )
        .bind(message, connection.id, repo.userId)
        .run();
      throw new BankError(message, e instanceof BankError ? e.status : 502);
    }
  });
}

export async function bankRoutes(
  req: Request,
  env: BankRouteEnv,
  user: User,
  client = new EnableBankingClient(env),
) {
  const url = new URL(req.url),
    path = appUrl(req).pathname,
    repo = new BankRepository(env.DB, user.id);
  try {
    if (path === "/api/bank/status" && req.method === "GET")
      return json({
        configured: bankConfigured(env),
        allowed: bankAllowed(env, user.id),
        environment: env.ENABLE_BANKING_ENVIRONMENT || null,
        userId: user.id,
      });
    if (path === "/api/bank/connections" && req.method === "GET") {
      const links = await repo.links();
      return json({
        connections: (await repo.connections()).map((c) => ({
          id: c.id,
          name: c.aspsp_name,
          country: c.aspsp_country,
          status: connectionStatus(c.status, c.consent_expires_at),
          expires: c.consent_expires_at,
          lastSync: c.last_synced_at,
          error: c.last_sync_error,
          revocationPending:
            c.status === "revoked" && Boolean(c.session_encrypted),
          accounts: links
            .filter((l) => l.connection_id === c.id)
            .map((l) => ({
              id: l.id,
              accountId: l.account_id,
              name: l.label,
              iban: l.iban_masked,
              currency: l.currency,
              enabled: Boolean(l.is_sync_enabled),
              available: Boolean(l.available),
              initializing: Boolean(l.initialize_balance),
            })),
        })),
      });
    }
    if (path === "/api/bank/rules" && req.method === "GET")
      return json({ rules: await repo.rules() });
    if (path.startsWith("/api/bank/rules/") && req.method === "DELETE") {
      await repo.locked(async () =>
        env.DB.prepare(
          "DELETE FROM categorization_rules WHERE id=? AND user_id=?",
        )
          .bind(path.split("/").at(-1), user.id)
          .run(),
      );
      return json({ ok: true });
    }
    if (path.startsWith("/api/bank/rules/") && req.method === "PATCH") {
      const fields = z.object({
        id: z.string().min(1).max(100),
        match_text: z.string().trim().min(2).max(120),
        match_type: z.enum(["contains", "starts_with", "exact"]),
        category: z.string().trim().min(1).max(120),
        priority: z.number().int().min(-100).max(100),
      });
      const input = z
        .object({
          rule: fields,
          previous: fields,
          applyExisting: z.boolean(),
        })
        .parse(await readBody(req));
      const id = path.split("/").at(-1);
      if (input.rule.id !== id || input.previous.id !== id)
        throw new BankError("Regla no válida.");
      return await repo.locked(async (lease) => {
        const rules = await repo.rules();
        const current = rules.find((r) => r.id === id);
        if (!current) throw new BankError("Regla no encontrada.", 404);
        if (
          Object.keys(input.previous).some(
            (key) =>
              current[key as keyof typeof current] !==
              input.previous[key as keyof typeof current],
          )
        )
          throw new BankError(
            "La regla cambió en otra pestaña. Actualiza la página antes de editarla.",
            409,
          );
        const { state, revision } = await repo.snapshot();
        const edited = {
          ...input.rule,
          match_text: normalize(input.rule.match_text),
          category: resolveCategory(state, input.rule.category),
        };
        if (edited.match_text.length < 2)
          throw new BankError(
            "Escribe al menos dos caracteres para identificar el concepto.",
          );
        let next;
        try {
          next = rememberCategory(state, edited.category);
        } catch (e) {
          throw new BankError((e as Error).message);
        }
        const transactions = input.applyExisting
          ? applyEditedCategoryRule(state.transactions, rules, edited)
          : state.transactions;
        const updated = transactions.filter(
          (t, i) => t !== state.transactions[i],
        ).length;
        const result = await repo.commit(
          { ...next, transactions },
          revision,
          lease,
          [
            env.DB.prepare(
              "UPDATE categorization_rules SET match_text=?,match_type=?,category=?,priority=? WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
            ).bind(
              edited.match_text,
              edited.match_type,
              edited.category,
              edited.priority,
              id,
              user.id,
              user.id,
              lease,
            ),
          ],
        );
        return json({ ...result, updated });
      });
    }
    if (path === "/api/bank/review" && req.method === "POST") {
      const input = z
        .object({
          id: z.string().max(100),
          category: z.string().trim().min(1).max(120),
          rule: z
            .object({
              text: z.string().trim().min(2).max(120),
              type: z
                .enum(["contains", "starts_with", "exact"])
                .default("contains"),
              priority: z.number().int().min(-100).max(100).default(0),
            })
            .optional(),
        })
        .parse(await readBody(req));
      return await repo.locked(async (lease) => {
        const { state, revision } = await repo.snapshot();
        if (!state.transactions.some((t) => t.id === input.id))
          throw new BankError("Movimiento no encontrado.", 404);
        const category = resolveCategory(state, input.category);
        let categorizedState;
        try {
          categorizedState = rememberCategory(state, category);
        } catch (e) {
          throw new BankError((e as Error).message);
        }
        const rule = input.rule
          ? {
              id: crypto.randomUUID(),
              match_text: normalize(input.rule.text),
              match_type: input.rule.type,
              category,
              priority: input.rule.priority,
            }
          : null;
        const transactions = state.transactions.map((t) =>
          t.id === input.id ||
          (rule && t.needsReview && categoryFor(t.description, [rule]))
            ? { ...t, category, needsReview: false }
            : t,
        );
        const statements = rule
          ? [
              env.DB.prepare(
                "INSERT INTO categorization_rules(id,user_id,match_text,match_type,category,priority,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
              ).bind(
                rule.id,
                user.id,
                rule.match_text,
                rule.match_type,
                rule.category,
                rule.priority,
                Math.floor(Date.now() / 1000),
                user.id,
                lease,
              ),
            ]
          : [];
        return json(
          await repo.commit(
            { ...categorizedState, transactions },
            revision,
            lease,
            statements,
          ),
        );
      });
    }
    if (path === "/api/bank/map" && req.method === "POST") {
      const input = z
        .object({
          linkId: z.string(),
          accountId: z.string().nullable().optional(),
          create: z
            .object({
              name: z.string().trim().min(1).max(120),
              automatic: z.boolean(),
              opening: z.number().int().safe(),
              openingDate: z.string(),
            })
            .optional(),
        })
        .parse(await readBody(req));
      return await repo.locked(async (lease) => {
        const link = (await repo.links()).find((l) => l.id === input.linkId);
        if (!link) throw new BankError("Cuenta bancaria no encontrada.", 404);
        if (!link.available)
          throw new BankError(
            "Esta cuenta no está en el consentimiento actual. Renueva la conexión.",
            409,
          );
        const c = await repo.connection(link.connection_id);
        if (
          ["revoked", "expired"].includes(
            connectionStatus(c.status, c.consent_expires_at),
          )
        )
          throw new BankError(
            "Renueva la conexión antes de asociar cuentas.",
            409,
          );
        const { state, revision } = await repo.snapshot();
        let accountId = input.accountId || null,
          accounts = [...state.accounts];
        if (input.create) {
          const a: Account = {
            id: crypto.randomUUID(),
            name: input.create.name,
            institution: c.aspsp_name.slice(0, 120),
            type: "checking",
            opening: input.create.automatic ? 0 : input.create.opening,
            openingDate: input.create.automatic
              ? syncWindow(null, today()).from
              : parseDate(input.create.openingDate),
            color: "#355b40",
          };
          accountId = a.id;
          accounts.push(a);
        }
        if (accountId && !accounts.some((a) => a.id === accountId))
          throw new BankError(
            "La cuenta elegida no pertenece a tu espacio.",
            400,
          );
        if (
          accountId &&
          (await repo.links()).some(
            (l) =>
              l.id !== link.id &&
              l.account_id === accountId &&
              l.is_sync_enabled,
          )
        )
          throw new BankError(
            "Esa cuenta ya está asociada a otro enlace bancario.",
            409,
          );
        const statement = env.DB.prepare(
          "UPDATE bank_account_links SET account_id=?,is_sync_enabled=?,initialize_balance=? WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
        ).bind(
          accountId,
          accountId ? 1 : 0,
          input.create?.automatic ? 1 : 0,
          link.id,
          user.id,
          user.id,
          lease,
        );
        const reset = env.DB.prepare(
          "UPDATE bank_connections SET last_synced_at=NULL,last_attempt_at=NULL WHERE id=? AND user_id=? AND EXISTS(SELECT 1 FROM finance_states WHERE user_id=? AND last_write_token=?)",
        ).bind(link.connection_id, user.id, user.id, lease);
        return json(
          await repo.commit({ ...state, accounts }, revision, lease, [
            statement,
            reset,
          ]),
        );
      });
    }
    requireEnabled(env, user.id);
    const minute = Math.floor(Date.now() / 60000);
    const rate = await env.DB.prepare(
      "INSERT INTO rate_limits(key,attempts,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts",
    )
      .bind(
        `bank-provider:${user.id}:${minute}`,
        Math.floor(Date.now() / 1000) + 120,
      )
      .first<{ attempts: number }>();
    if (!rate || rate.attempts > 20)
      throw new BankError(
        "Demasiadas operaciones bancarias seguidas. Espera un minuto.",
        429,
      );
    if (path === "/api/bank/aspsps" && req.method === "GET")
      return json({ banks: await client.listAspsps("ES") });
    if (path === "/api/bank/authorize" && req.method === "POST") {
      const input = z
        .object({
          name: z.string().min(1).max(200),
          country: z.literal("ES"),
          connectionId: z.string().optional(),
        })
        .parse(await readBody(req));
      return await repo.locked(async () => {
        const callback = new URL(env.ENABLE_BANKING_REDIRECT_URL!);
        if (
          callback.origin !== url.origin ||
          callback.pathname !== appBase(req) + "/api/bank/callback" ||
          (callback.protocol !== "https:" &&
            !["localhost", "127.0.0.1"].includes(callback.hostname))
        )
          throw new BankError(
            "La URL de retorno no coincide con este despliegue.",
            503,
          );
        const existing = (await repo.connections()).find(
          (c) =>
            c.aspsp_name === input.name && c.aspsp_country === input.country,
        );
        if (input.connectionId && existing?.id !== input.connectionId)
          throw new BankError("Conexión no encontrada.", 404);
        const application = await client.getApplication();
        if (
          application.environment?.toUpperCase() !==
          env.ENABLE_BANKING_ENVIRONMENT
        )
          throw new BankError(
            "El entorno de Enable Banking no coincide con el configurado.",
            503,
          );
        const bank = (await client.listAspsps("ES")).find(
          (b) =>
            b.name === input.name &&
            b.country === input.country &&
            b.psu_types.includes("personal"),
        );
        if (!bank)
          throw new BankError(
            "Este banco no está disponible para cuentas personales en tu aplicación.",
            404,
          );
        const nonce = randomToken(),
          stateHash = await sha256(nonce),
          token = readCookie(
            req,
            url.protocol === "https:" ? "__Host-finanx" : "finanx_local",
          );
        const hash = await sha256(token);
        // One outstanding attempt per user; a second tab cannot keep an old state alive.
        await env.DB.batch([
          env.DB.prepare("DELETE FROM bank_oauth_states WHERE user_id=?").bind(
            user.id,
          ),
          env.DB.prepare(
            "INSERT INTO bank_oauth_states(state_hash,user_id,session_token_hash,connection_id,aspsp_name,aspsp_country,expires_at) VALUES (?,?,?,?,?,?,?)",
          ).bind(
            stateHash,
            user.id,
            hash,
            existing?.id || null,
            bank.name,
            bank.country,
            Math.floor(Date.now() / 1000) + 600,
          ),
        ]);
        const auth = await client.startAuthorization({
          aspsp: bank,
          state: nonce,
          redirectUrl: callback.href,
          userId: user.id,
        });
        const destination = new URL(auth.url);
        if (destination.protocol !== "https:")
          throw new BankError(
            "El proveedor devolvió una redirección no segura.",
            502,
          );
        return json({ url: auth.url }, 200, {
          "Set-Cookie": nonceCookie(req, nonce),
        });
      });
    }
    const match = path.match(
      /^\/api\/bank\/connections\/([^/]+)\/(sync|disconnect)$/,
    );
    if (match && req.method === "POST") {
      let c = await repo.connection(match[1]);
      if (match[2] === "sync") {
        const input = z
          .object({ automatic: z.boolean().default(false) })
          .parse(await readBody(req));
        return json(
          await syncConnection(repo, env, c, input.automatic, client),
        );
      }
      return await repo.locked(async () => {
        c = await repo.connection(c.id);
        let failed = false;
        if (c.session_encrypted) {
          try {
            await client.revokeSession(
              await decrypt(
                c.session_encrypted,
                env.BANK_TOKEN_ENCRYPTION_KEY!,
                user.id + ":" + c.id,
              ),
            );
          } catch (e) {
            if (!(e instanceof BankProviderError && e.status === 404))
              failed = true;
          }
        }
        await env.DB.batch([
          env.DB.prepare(
            "UPDATE bank_connections SET status='revoked',session_encrypted=?,last_sync_error=? WHERE id=? AND user_id=?",
          ).bind(
            failed ? c.session_encrypted : null,
            failed
              ? "Sincronización detenida. El banco no confirmó la revocación; reintenta desconectar."
              : null,
            c.id,
            user.id,
          ),
          env.DB.prepare(
            "UPDATE bank_account_links SET is_sync_enabled=0 WHERE connection_id=? AND user_id=?",
          ).bind(c.id, user.id),
          env.DB.prepare(
            "DELETE FROM bank_oauth_states WHERE connection_id=? AND user_id=?",
          ).bind(c.id, user.id),
        ]);
        return json({ ok: true, revocationPending: failed });
      });
    }
    return json({ error: "Ruta bancaria no encontrada." }, 404);
  } catch (e) {
    if (e instanceof z.ZodError)
      return json({ error: "Revisa los datos de la operación bancaria." }, 400);
    if (e instanceof BankError) return json({ error: e.message }, e.status);
    console.error("Bank request failed", {
      operation: path.split("/").slice(0, 4).join("/"),
      type: e instanceof Error ? e.name : "unknown",
      providerStatus: e instanceof BankProviderError ? e.status : undefined,
      providerCode: e instanceof BankProviderError ? e.code : undefined,
    });
    return json({ error: safeProviderMessage(e) }, 502);
  }
}
