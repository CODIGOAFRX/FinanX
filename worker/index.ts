import { z } from "zod";
import { emptyState, stateSchema } from "../src/lib/domain";
import { bankCallback, bankRoutes, type BankRouteEnv } from "./bank/routes";
import { APP_PATH, appBase, appUrl } from "./paths";
interface Env extends BankRouteEnv {
  DB: D1Database;
  ASSETS: Fetcher;
  PUBLIC_APP_URL?: string;
}
const SESSION_AGE = 60 * 60 * 12;
const encoder = new TextEncoder();
const hex = (buffer: ArrayBuffer) =>
  Array.from(new Uint8Array(buffer), (v) =>
    v.toString(16).padStart(2, "0"),
  ).join("");
async function digest(value: string) {
  return hex(await crypto.subtle.digest("SHA-256", encoder.encode(value)));
}
async function passwordHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  return hex(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: encoder.encode(salt),
        iterations: 100000,
        hash: "SHA-256",
      },
      key,
      256,
    ),
  );
}
function equal(a: string, b: string) {
  let mismatch = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    mismatch |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return mismatch === 0;
}
const security = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};
function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
) {
  return Response.json(body, { status, headers: { ...security, ...headers } });
}
function cookieName(req: Request) {
  return new URL(req.url).protocol === "https:"
    ? "__Host-finanx"
    : "finanx_local";
}
function cookie(req: Request, token: string, maxAge = SESSION_AGE) {
  return `${cookieName(req)}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`;
}
function token(req: Request) {
  return (
    req.headers
      .get("Cookie")
      ?.split(";")
      .map((s) => s.trim())
      .find((s) => s.startsWith(cookieName(req) + "="))
      ?.slice(cookieName(req).length + 1) || ""
  );
}
async function session(req: Request, env: Env) {
  const t = token(req);
  if (!/^[a-f0-9]{64}$/.test(t)) return null;
  return env.DB.prepare(
    "SELECT users.id,users.email FROM sessions JOIN users ON users.id=sessions.user_id WHERE token_hash=? AND expires_at>?",
  )
    .bind(await digest(t), Math.floor(Date.now() / 1000))
    .first<{ id: string; email: string }>();
}
async function newSession(req: Request, env: Env, id: string) {
  const raw = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
  await env.DB.prepare(
    "INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)",
  )
    .bind(await digest(raw), id, Math.floor(Date.now() / 1000) + SESSION_AGE)
    .run();
  return cookie(req, raw);
}
async function rateLimit(env: Env, key: string, max: number, seconds: number) {
  const now = Math.floor(Date.now() / 1000),
    bucket = Math.floor(now / seconds);
  const row = await env.DB.prepare(
    "INSERT INTO rate_limits(key,attempts,expires_at) VALUES (?,1,?) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1 RETURNING attempts",
  )
    .bind(`${key}:${bucket}`, now + seconds * 2)
    .first<{ attempts: number }>();
  return (row?.attempts || max + 1) <= max;
}
async function body(req: Request, max = 4_000_000) {
  if (Number(req.headers.get("Content-Length") || 0) > max)
    throw new Error("TOO_LARGE");
  const reader = req.body?.getReader();
  if (!reader) throw new Error("INVALID_BODY");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel();
      throw new Error("TOO_LARGE");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const original = new URL(req.url);
    if (env.PUBLIC_APP_URL && original.hostname.endsWith(".workers.dev")) {
      const destination = new URL(env.PUBLIC_APP_URL);
      destination.pathname = destination.pathname.replace(/\/$/, "") + appUrl(req).pathname;
      destination.search = original.search;
      return Response.redirect(destination.href, 308);
    }
    if (original.pathname === APP_PATH) {
      original.pathname += "/";
      return Response.redirect(original.href, 308);
    }
    const url = appUrl(req);
    if (!url.pathname.startsWith("/api/")) {
      const response = await env.ASSETS.fetch(new Request(url, req));
      const location = response.headers.get("Location");
      if (location && appBase(req)) {
        const destination = new URL(location, url);
        if (destination.origin === url.origin) {
          destination.pathname = appBase(req) + destination.pathname;
          const headers = new Headers(response.headers);
          headers.set("Location", destination.href);
          return new Response(response.body, { status: response.status, headers });
        }
      }
      return response;
    }
    try {
      if (!env.DB)
        return json(
          { error: "El espacio privado aún no está configurado." },
          503,
        );
      if (req.method !== "GET") {
        if (req.headers.get("Origin") !== url.origin)
          return json({ error: "Origen no permitido" }, 403);
        if (!req.headers.get("Content-Type")?.startsWith("application/json"))
          return json({ error: "Formato no permitido" }, 415);
      }
      if (url.pathname === "/api/bank/callback" && req.method === "GET")
        return bankCallback(req, env);
      if (url.pathname === "/api/register" || url.pathname === "/api/login") {
        if (req.method !== "POST")
          return json({ error: "Método no permitido" }, 405);
        const ip = req.headers.get("CF-Connecting-IP") || "local";
        const ipHash = await digest(ip);
        if (!(await rateLimit(env, `auth:${ipHash}`, 20, 900)))
          return json(
            { error: "Demasiados intentos. Vuelve a probar en 15 minutos." },
            429,
            { "Retry-After": "900" },
          );
        const credentials = z
          .object({
            email: z.string().trim().toLowerCase().email().max(254),
            password: z.string().min(1).max(128),
          })
          .safeParse(await body(req, 4096));
        if (!credentials.success)
          return json({ error: "Revisa el correo y la contraseña." }, 400);
        const { email, password } = credentials.data;
        if (!(await rateLimit(env, `email:${await digest(email)}`, 15, 900)))
          return json(
            {
              error: "Demasiados intentos para esta cuenta. Espera 15 minutos.",
            },
            429,
          );
        if (url.pathname === "/api/register") {
          if (password.length < 12)
            return json(
              { error: "Usa una contraseña de al menos 12 caracteres." },
              400,
            );
          if (!(await rateLimit(env, `register:${ipHash}`, 5, 3600)))
            return json(
              {
                error:
                  "Se ha alcanzado el límite de altas. Inténtalo más tarde.",
              },
              429,
            );
          const id = crypto.randomUUID(),
            salt = hex(crypto.getRandomValues(new Uint8Array(16)).buffer),
            hash = await passwordHash(password, salt),
            now = Math.floor(Date.now() / 1000);
          try {
            await env.DB.batch([
              env.DB.prepare(
                "INSERT INTO users(id,email,password_hash,salt,created_at) VALUES (?,?,?,?,?)",
              ).bind(id, email, hash, salt, now),
              env.DB.prepare(
                "INSERT INTO finance_states(user_id,data,revision,updated_at) VALUES (?,?,0,?)",
              ).bind(id, JSON.stringify(emptyState()), now),
            ]);
          } catch {
            return json(
              {
                error:
                  "No se pudo crear la cuenta. Si ya tienes una, inicia sesión.",
              },
              409,
            );
          }
          return json({ user: email }, 201, {
            "Set-Cookie": await newSession(req, env, id),
          });
        }
        const user = await env.DB.prepare(
          "SELECT id,password_hash,salt FROM users WHERE email=?",
        )
          .bind(email)
          .first<{ id: string; password_hash: string; salt: string }>();
        const calculated = await passwordHash(
          password,
          user?.salt || "00000000000000000000000000000000",
        );
        if (!user || !equal(calculated, user.password_hash))
          return json({ error: "Correo o contraseña incorrectos." }, 401);
        const oldToken = token(req);
        if (oldToken)
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?")
            .bind(await digest(oldToken))
            .run();
        return json({ user: email }, 200, {
          "Set-Cookie": await newSession(req, env, user.id),
        });
      }
      if (url.pathname === "/api/logout" && req.method === "POST") {
        const t = token(req);
        if (t)
          await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?")
            .bind(await digest(t))
            .run();
        return json({ ok: true }, 200, { "Set-Cookie": cookie(req, "", 0) });
      }
      const user = await session(req, env);
      if (url.pathname === "/api/session" && req.method === "GET")
        return json({ user: user?.email || null });
      if (!user)
        return json(
          {
            error:
              "Tu sesión ha caducado. Inicia sesión de nuevo; tus datos se conservan.",
          },
          401,
        );
      if (url.pathname.startsWith("/api/bank/"))
        return bankRoutes(req, env, user);
      if (url.pathname === "/api/state" && req.method === "GET") {
        const row = await env.DB.prepare(
          "SELECT data,revision FROM finance_states WHERE user_id=?",
        )
          .bind(user.id)
          .first<{ data: string; revision: number }>();
        return json({
          state: row ? JSON.parse(row.data) : emptyState(),
          revision: row?.revision || 0,
        });
      }
      if (url.pathname === "/api/state" && req.method === "PUT") {
        if (!(await rateLimit(env, `write:${user.id}`, 120, 60)))
          return json(
            { error: "Demasiados cambios seguidos. Espera un minuto." },
            429,
          );
        const parsed = z
          .object({ state: stateSchema, revision: z.number().int().min(0) })
          .safeParse(await body(req));
        if (!parsed.success)
          return json(
            {
              error:
                "Los datos no son válidos. Revisa importes, fechas y cuentas.",
            },
            400,
          );
        const { state, revision } = parsed.data;
        const linked = await env.DB.prepare(
          "SELECT account_id FROM bank_account_links WHERE user_id=? AND account_id IS NOT NULL AND is_sync_enabled=1",
        )
          .bind(user.id)
          .all<{ account_id: string }>();
        if (
          linked.results.some(
            (link) => !state.accounts.some((a) => a.id === link.account_id),
          )
        )
          return json(
            {
              error:
                "Desasocia las cuentas bancarias antes de eliminarlas o restaurar una copia sin ellas.",
            },
            409,
          );
        const result = await env.DB.prepare(
          "UPDATE finance_states SET data=?,revision=revision+1,updated_at=?,last_write_token=NULL WHERE user_id=? AND revision=?",
        )
          .bind(
            JSON.stringify(state),
            Math.floor(Date.now() / 1000),
            user.id,
            revision,
          )
          .run();
        if (result.meta.changes !== 1)
          return json(
            {
              error:
                "Hay cambios guardados en otra pestaña. Recarga antes de volver a editar para no sobrescribirlos.",
            },
            409,
          );
        return json({ revision: revision + 1 });
      }
      return json({ error: "Ruta no disponible" }, 404);
    } catch (error) {
      if (error instanceof Error && error.message === "TOO_LARGE")
        return json({ error: "El archivo supera el tamaño permitido." }, 413);
      if (error instanceof SyntaxError)
        return json({ error: "JSON no válido" }, 400);
      console.error(
        "FinanX API failure",
        error instanceof Error ? error.name : "unknown",
      );
      return json(
        { error: "No se pudo completar la operación. Inténtalo de nuevo." },
        500,
      );
    }
  },
  async scheduled(_event: ScheduledController, env: Env) {
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM sessions WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM rate_limits WHERE expires_at<?").bind(now),
      env.DB.prepare("DELETE FROM bank_oauth_states WHERE expires_at<?").bind(
        now,
      ),
      env.DB.prepare("DELETE FROM bank_sync_locks WHERE expires_at<?").bind(
        now,
      ),
    ]);
  },
} satisfies ExportedHandler<Env>;
