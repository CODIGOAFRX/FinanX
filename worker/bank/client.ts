import { z } from "zod";
import { signJwt } from "./crypto";
export interface BankEnv {
  ENABLE_BANKING_APP_ID?: string;
  ENABLE_BANKING_PRIVATE_KEY?: string;
  ENABLE_BANKING_REDIRECT_URL?: string;
  BANK_TOKEN_ENCRYPTION_KEY?: string;
  BANK_ALLOWED_USER_IDS?: string;
  ENABLE_BANKING_ENVIRONMENT?: string;
}
export class BankProviderError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super("No se pudo consultar el proveedor bancario.");
  }
}
const accountSchema = z.object({
  uid: z.string().optional(),
  identification_hash: z.string(),
  identification_hashes: z.array(z.string()).optional(),
  account_id: z.object({ iban: z.string().optional() }).optional(),
  currency: z.string(),
  // Provider-specific descriptive metadata is unused; let Zod strip it.
  // Some live banks return non-string details, which must not block consent.
  product: z.string().optional(),
});
export const bankSessionSchema = z.object({
  session_id: z.string(),
  accounts: z.array(accountSchema),
  aspsp: z.object({ name: z.string(), country: z.string() }),
  access: z.object({ valid_until: z.string().datetime({ offset: true }) }),
});
export type BankAccount = z.infer<typeof accountSchema>;
export interface Aspsp {
  name: string;
  country: string;
  maximum_consent_validity: number;
  psu_types: string[];
}
export interface BankTransaction {
  entry_reference?: string;
  transaction_id?: string;
  transaction_amount: { amount: string; currency: string };
  credit_debit_indicator: string;
  status: string;
  booking_date?: string;
  value_date?: string;
  transaction_date?: string;
  remittance_information?: string[];
  creditor?: { name?: string };
  debtor?: { name?: string };
  creditor_account?: { iban?: string };
  debtor_account?: { iban?: string };
}
export interface BankBalance {
  balance_amount: { amount: string; currency: string };
  balance_type: string;
  reference_date?: string;
  last_change_date_time?: string;
}
export class EnableBankingClient {
  constructor(
    private env: BankEnv,
    private transport: typeof fetch = (...args) => fetch(...args),
  ) {}
  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    if (!this.env.ENABLE_BANKING_APP_ID || !this.env.ENABLE_BANKING_PRIVATE_KEY)
      throw new BankProviderError(503, "NOT_CONFIGURED");
    const jwt = await signJwt(
      this.env.ENABLE_BANKING_APP_ID,
      this.env.ENABLE_BANKING_PRIVATE_KEY,
    );
    // Fixed origin: configuration or caller input cannot redirect signed requests elsewhere.
    let response: Response;
    try {
      response = await this.transport.call(globalThis, "https://api.enablebanking.com" + path, {
        method,
        redirect: "manual",
        headers: {
          Authorization: `Bearer ${jwt}`,
          "Content-Type": "application/json",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      throw new BankProviderError(502, "UNAVAILABLE");
    }
    if (response.status >= 300 && response.status < 400)
      throw new BankProviderError(502, "UNEXPECTED_REDIRECT");
    if (!response.ok) {
      const error = (await response.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
      };
      throw new BankProviderError(
        response.status,
        String(error.error || error.code || "PROVIDER_ERROR").slice(0, 80),
      );
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  async listAspsps(country = "ES") {
    const data = await this.request<{ aspsps: Aspsp[] }>(
      "GET",
      `/aspsps?country=${encodeURIComponent(country)}`,
    );
    return data.aspsps;
  }
  getApplication() {
    return this.request<{ environment: string; active: boolean; name: string }>(
      "GET",
      "/application",
    );
  }
  startAuthorization(params: {
    aspsp: Aspsp;
    state: string;
    redirectUrl: string;
    userId: string;
  }) {
    const seconds = Math.min(
      params.aspsp.maximum_consent_validity,
      180 * 86400,
    );
    if (!Number.isFinite(seconds) || seconds <= 0)
      throw new BankProviderError(400, "INVALID_CONSENT");
    return this.request<{ url: string; authorization_id: string }>(
      "POST",
      "/auth",
      {
        access: {
          valid_until: new Date(Date.now() + seconds * 1000).toISOString(),
          balances: true,
          transactions: true,
        },
        aspsp: { name: params.aspsp.name, country: params.aspsp.country },
        state: params.state,
        redirect_url: params.redirectUrl,
        psu_type: "personal",
        language: "es",
        psu_id: params.userId,
      },
    );
  }
  async createSession(code: string) {
    return bankSessionSchema.parse(
      await this.request("POST", "/sessions", { code }),
    );
  }
  getSession(id: string) {
    return this.request<{ status: string; access: { valid_until: string } }>(
      "GET",
      `/sessions/${encodeURIComponent(id)}`,
    );
  }
  revokeSession(id: string) {
    return this.request("DELETE", `/sessions/${encodeURIComponent(id)}`);
  }
  async getBalances(id: string) {
    return (
      await this.request<{ balances: BankBalance[] }>(
        "GET",
        `/accounts/${encodeURIComponent(id)}/balances`,
      )
    ).balances;
  }
  async getTransactions(id: string, dateFrom: string, dateTo: string) {
    const result: BankTransaction[] = [];
    let key: string | undefined;
    const visited = new Set<string>();
    for (let page = 0; page < 100; page++) {
      const query = new URLSearchParams({
        date_from: dateFrom,
        date_to: dateTo,
      });
      if (key) query.set("continuation_key", key);
      const data = await this.request<{
        transactions: BankTransaction[];
        continuation_key?: string;
      }>("GET", `/accounts/${encodeURIComponent(id)}/transactions?${query}`);
      if (!Array.isArray(data.transactions))
        throw new BankProviderError(502, "INVALID_DATA");
      result.push(...data.transactions);
      if (result.length > 20000)
        throw new BankProviderError(422, "TOO_MANY_TRANSACTIONS");
      key = data.continuation_key;
      if (!key) return result;
      if (visited.has(key)) throw new BankProviderError(502, "PAGINATION_LOOP");
      visited.add(key);
    }
    throw new BankProviderError(422, "TOO_MANY_PAGES");
  }
}
