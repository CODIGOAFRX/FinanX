import { beforeAll, describe, expect, it, vi } from "vitest";
import { webcrypto, createPrivateKey } from "node:crypto";
import {
  bankFingerprint,
  categoryFor,
  connectionStatus,
  mergeBankTransactions,
  syncWindow,
} from "../src/lib/banking";
import {
  base64,
  decrypt,
  encrypt,
  identityHash,
  maskIban,
  signJwt,
  unbase64,
} from "../worker/bank/crypto";
import {
  EnableBankingClient,
  type BankTransaction,
} from "../worker/bank/client";
import {
  emptyState,
  fingerprint,
  totals,
  type Transaction,
} from "../src/lib/domain";
let pem: string, publicKey: CryptoKey;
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
  publicKey = pair.publicKey;
  pem =
    "-----BEGIN PRIVATE KEY-----\n" +
    base64(
      new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
    ) +
    "\n-----END PRIVATE KEY-----";
});
const raw = (overrides: Partial<BankTransaction> = {}): BankTransaction => ({
  entry_reference: "ref1",
  transaction_amount: { amount: "12.50", currency: "EUR" },
  credit_debit_indicator: "DBIT",
  status: "BOOK",
  booking_date: "2026-09-20",
  remittance_information: ["Mercadona"],
  ...overrides,
});
const row = (r = raw(), id = "a:stable") => ({
  raw: r,
  accountId: "a",
  externalId: id,
});
const secret = base64(new Uint8Array(32).fill(7));
describe("Enable Banking cryptography", () => {
  it("signs a verifiable RS256 JWT with correct app id and one-hour expiry", async () => {
    const token = await signJwt("app-uuid", pem, 1000);
    const [h, b, s] = token.split(".");
    expect(JSON.parse(atob(h))).toEqual({
      typ: "JWT",
      alg: "RS256",
      kid: "app-uuid",
    });
    expect(JSON.parse(atob(b))).toEqual({
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: 1000,
      exp: 4600,
    });
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        unbase64(s.replace(/-/g, "+").replace(/_/g, "/")),
        new TextEncoder().encode(h + "." + b),
      ),
    ).toBe(true);
  });
  it("accepts the PKCS1 key format from the annex", async () => {
    const pkcs1 = createPrivateKey(pem)
      .export({ type: "pkcs1", format: "pem" })
      .toString();
    expect((await signJwt("app", pkcs1)).split(".")).toHaveLength(3);
  });
  it("encrypts session ids with random IVs and binds them to their owner", async () => {
    const a = await encrypt("session-id", secret, "user:a"),
      b = await encrypt("session-id", secret, "user:a");
    expect(a).not.toContain("session-id");
    expect(a).not.toBe(b);
    expect(await decrypt(a, secret, "user:a")).toBe("session-id");
    await expect(decrypt(a, secret, "user:b")).rejects.toThrow();
    await expect(
      decrypt(a, base64(new Uint8Array(32).fill(8)), "user:a"),
    ).rejects.toThrow();
  });
  it("stores masked IBAN and a keyed fingerprint", async () => {
    expect(maskIban("ES1234567890123456789012")).toBe(
      "ES•• •••• •••• •••• 9012",
    );
    expect(await identityHash("ES1234", secret)).not.toContain("ES1234");
  });
});
describe("Bank import correctness", () => {
  it("converts a CSV pair into one own-account transfer instead of duplicating it", () => {
    const base: Transaction = {
      id: "csv-a",
      accountId: "a",
      type: "expense",
      amount: 1250,
      date: "2026-09-20",
      description: "Mercadona",
      category: "Otros",
      source: "csv",
    };
    const pair = [
      base,
      {
        ...base,
        id: "csv-b",
        accountId: "b",
        type: "income" as const,
        description: "Ahorro",
      },
    ];
    const debit = { ...row(raw(), "a:debit"), counterpartyAccountId: "b" };
    const credit = {
      raw: raw({
        credit_debit_indicator: "CRDT",
        remittance_information: ["Ahorro"],
      }),
      accountId: "b",
      counterpartyAccountId: "a",
      externalId: "b:credit",
    };
    const result = mergeBankTransactions(pair, [debit, credit], [], "c");
    expect(result.transactions).toHaveLength(1);
    expect(
      totals(result.transactions, "2026-09-01", "2026-09-30").expense,
    ).toBe(0);
  });
  it("imports the same batch only once", () => {
    const first = mergeBankTransactions([], [row()], [], "c");
    const second = mergeBankTransactions(first.transactions, [row()], [], "c");
    expect(first.result.imported).toBe(1);
    expect(second.result.imported).toBe(0);
    expect(second.result.duplicatesSkipped).toBe(1);
  });
  it("does not import pending, cancelled, held or unknown statuses", () => {
    const result = mergeBankTransactions(
      [],
      ["PDNG", "CNCL", "HOLD", "unknown"].map((status) => row(raw({ status }))),
      [],
      "c",
    );
    expect(result.transactions).toHaveLength(0);
    expect(result.result.pendingSkipped).toBe(4);
  });
  it("uses CRDT / DBIT instead of sign", () => {
    const result = mergeBankTransactions(
      [],
      [
        row(
          raw({
            credit_debit_indicator: "CRDT",
            transaction_amount: { amount: "-12.50", currency: "EUR" },
          }),
        ),
      ],
      [],
      "c",
    );
    expect(result.transactions[0].type).toBe("income");
    expect(result.transactions[0].amount).toBe(1250);
  });
  it("skips non-EUR and invalid dates explicitly", () => {
    const result = mergeBankTransactions(
      [],
      [
        row(raw({ transaction_amount: { amount: "3", currency: "USD" } })),
        row(raw({ booking_date: "2026-02-31" })),
      ],
      [],
      "c",
    );
    expect(result.transactions).toHaveLength(0);
    expect(result.result.errors).toHaveLength(2);
  });
  it("deduplicates CSV and bank imports, preserving the manual category", () => {
    const csv: Transaction = {
      id: "csv",
      accountId: "a",
      type: "expense",
      amount: 1250,
      date: "2026-09-20",
      description: "  MERCADÓNA  ",
      category: "Compras",
      source: "csv",
    };
    csv.fingerprint = fingerprint(csv);
    const result = mergeBankTransactions([csv], [row()], [], "c");
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].category).toBe("Compras");
    expect(result.transactions[0].externalIds).toEqual(["a:stable"]);
  });
  it("does not merge identical genuine purchases with distinct stable ids", () => {
    const result = mergeBankTransactions(
      [],
      [row(raw(), "a:1"), row(raw(), "a:2")],
      [],
      "c",
    );
    expect(result.transactions).toHaveLength(2);
  });
  it("fallback hashes are scoped by account and direction", () => {
    const a = {
      accountId: "a",
      type: "expense" as const,
      date: "2026-09-20",
      amount: 1250,
      description: "Café",
    };
    expect(bankFingerprint(a)).not.toBe(
      bankFingerprint({ ...a, accountId: "b" }),
    );
    expect(bankFingerprint(a)).not.toBe(
      bankFingerprint({ ...a, type: "income" }),
    );
  });
  it("coalesces the two bank sides of an own-account transfer", () => {
    const debit = { ...row(raw(), "a:debit"), counterpartyAccountId: "b" };
    const credit = {
      raw: raw({
        credit_debit_indicator: "CRDT",
        remittance_information: ["Ahorro"],
      }),
      accountId: "b",
      counterpartyAccountId: "a",
      externalId: "b:credit",
    };
    const result = mergeBankTransactions([], [debit, credit], [], "c");
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0].type).toBe("transfer");
    expect(result.transactions[0].externalIds).toHaveLength(2);
    expect(totals(result.transactions, "2026-09-01", "2026-09-30")).toEqual({
      income: 0,
      expense: 0,
      net: 0,
    });
  });
  it("uses a seven-day overlap to capture late booked entries", () => {
    expect(syncWindow("2026-09-20T22:00:00Z", "2026-09-25")).toEqual({
      from: "2026-09-13",
      to: "2026-09-25",
    });
    expect(syncWindow(null, "2026-09-20").from).toBe("2026-06-22");
    const result = mergeBankTransactions(
      [],
      [row(raw({ booking_date: "2026-09-15" }))],
      [],
      "c",
    );
    expect(result.result.imported).toBe(1);
  });
  it("applies rules by priority and normalizes accents and whitespace", () => {
    const rules = [
      {
        id: "1",
        match_text: "merc",
        match_type: "contains" as const,
        priority: 0,
        category: "Otros",
      },
      {
        id: "2",
        match_text: "MERCADONA",
        match_type: "exact" as const,
        priority: 10,
        category: "Alimentación",
      },
    ];
    expect(categoryFor("  Mercadóna ", rules)).toBe("Alimentación");
    expect(
      mergeBankTransactions([], [row()], rules, "c").transactions[0]
        .needsReview,
    ).toBe(false);
    expect(
      mergeBankTransactions([], [row()], [], "c").transactions[0].needsReview,
    ).toBe(true);
  });
  it("transitions active → expiring → expired without modifying transactions", () => {
    const expiry = "2026-10-01T00:00:00Z";
    expect(connectionStatus("active", expiry, Date.parse("2026-09-01"))).toBe(
      "active",
    );
    expect(connectionStatus("active", expiry, Date.parse("2026-09-20"))).toBe(
      "expiring",
    );
    expect(connectionStatus("active", expiry, Date.parse("2026-10-02"))).toBe(
      "expired",
    );
    expect(connectionStatus("revoked", expiry, Date.parse("2026-10-02"))).toBe(
      "revoked",
    );
  });
});
describe("Provider contract", () => {
  it("rejects redirects without forwarding credentials, using the Workers-supported mode", async () => {
    const transport = vi.fn().mockResolvedValue(new Response(null, {
      status: 302, headers: { Location: "https://other.example" },
    }));
    const client = new EnableBankingClient(
      { ENABLE_BANKING_APP_ID: "id", ENABLE_BANKING_PRIVATE_KEY: pem }, transport,
    );
    await expect(client.listAspsps()).rejects.toMatchObject({ code: "UNEXPECTED_REDIRECT" });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1].redirect).toBe("manual");
  });
  it("calls fetch with the global receiver required by Cloudflare Workers", async () => {
    const transport = async function (this: unknown) {
      if (this !== globalThis) throw new TypeError("Illegal invocation");
      return Response.json({ aspsps: [] });
    };
    const client = new EnableBankingClient(
      { ENABLE_BANKING_APP_ID: "id", ENABLE_BANKING_PRIVATE_KEY: pem },
      transport as typeof fetch,
    );
    await expect(client.listAspsps()).resolves.toEqual([]);
  });
  it("paginates and uses only the fixed provider origin, never transaction_id for dedupe", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ transactions: [raw()], continuation_key: "next" }),
      )
      .mockResolvedValueOnce(
        Response.json({ transactions: [raw({ entry_reference: "ref2" })] }),
      );
    const client = new EnableBankingClient(
      { ENABLE_BANKING_APP_ID: "id", ENABLE_BANKING_PRIVATE_KEY: pem },
      transport,
    );
    const result = await client.getTransactions(
      "account",
      "2026-09-13",
      "2026-09-20",
    );
    expect(result).toHaveLength(2);
    expect(transport.mock.calls[1][0]).toContain("continuation_key=next");
    expect(transport.mock.calls[0][0]).toMatch(
      /^https:\/\/api.enablebanking.com\//,
    );
    expect(transport.mock.calls[0][1].headers.Authorization).toMatch(
      /^Bearer /,
    );
  });
  it("never returns a partial result when later pages fail", async () => {
    const transport = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ transactions: [raw()], continuation_key: "next" }),
      )
      .mockResolvedValueOnce(
        Response.json({ error: "RATE_LIMIT" }, { status: 429 }),
      );
    const client = new EnableBankingClient(
      { ENABLE_BANKING_APP_ID: "id", ENABLE_BANKING_PRIVATE_KEY: pem },
      transport,
    );
    await expect(
      client.getTransactions("a", "2026-09-01", "2026-09-20"),
    ).rejects.toMatchObject({ status: 429 });
  });
  it("uses the bank-specific consent limit instead of assuming 180 days", async () => {
    const transport = vi
      .fn()
      .mockResolvedValue(
        Response.json({
          url: "https://enablebanking.com/auth",
          authorization_id: "id",
        }),
      );
    const client = new EnableBankingClient(
      { ENABLE_BANKING_APP_ID: "id", ENABLE_BANKING_PRIVATE_KEY: pem },
      transport,
    );
    const before = Date.now();
    await client.startAuthorization({
      aspsp: {
        name: "Test",
        country: "ES",
        psu_types: ["personal"],
        maximum_consent_validity: 3600,
      },
      state: "s",
      redirectUrl: "https://finanx.example/api/bank/callback",
      userId: "u",
    });
    const sent = JSON.parse(transport.mock.calls[0][1].body);
    expect(Date.parse(sent.access.valid_until) - before).toBeLessThanOrEqual(
      3601000,
    );
    expect(sent.psu_type).toBe("personal");
    expect(sent.credentials).toBeUndefined();
  });
});
