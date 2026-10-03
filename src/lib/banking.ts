import { addDays, differenceInCalendarDays, parseISO } from "date-fns";
import { iso, parseDate, parseMoney, type Transaction } from "./domain";
import type { BankTransaction } from "../../worker/bank/client";
export interface CategorizationRule {
  id: string;
  match_text: string;
  match_type: "contains" | "starts_with" | "exact";
  category: string;
  priority: number;
}
export function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLocaleLowerCase("es")
    .replace(/\s+/g, " ");
}
function categoryRuleMatcher(rules: CategorizationRule[]) {
  const sorted = [...rules]
    .sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
    .map((r) => ({ ...r, match_text: normalize(r.match_text) }));
  return (description: string) => {
    const text = normalize(description);
    return sorted.find((r) => {
      const match = r.match_text;
      return (
        match.length > 0 &&
        (r.match_type === "exact"
          ? text === match
          : r.match_type === "starts_with"
            ? text.startsWith(match)
            : text.includes(match))
      );
    });
  };
}
export function categoryFor(description: string, rules: CategorizationRule[]) {
  return categoryRuleMatcher(rules)(description)?.category;
}
export function applyEditedCategoryRule(
  transactions: Transaction[],
  rules: CategorizationRule[],
  edited: CategorizationRule,
) {
  const updatedRules = rules.map((r) => (r.id === edited.id ? edited : r));
  const match = categoryRuleMatcher(updatedRules);
  return transactions.map((t) =>
    t.type !== "transfer" &&
    (t.category !== edited.category || t.needsReview) &&
    match(t.description)?.id === edited.id
      ? { ...t, category: edited.category, needsReview: false }
      : t,
  );
}
export function syncWindow(lastSync: string | null, asOf: string) {
  return {
    from: iso(
      addDays(parseISO(lastSync?.slice(0, 10) || asOf), lastSync ? -7 : -90),
    ),
    to: asOf,
  };
}
export function connectionStatus(
  status: string,
  expires: string,
  now = Date.now(),
) {
  if (status === "revoked") return "revoked";
  const remaining = Date.parse(expires) - now;
  if (!Number.isFinite(remaining) || remaining <= 0 || status === "expired")
    return "expired";
  if (status === "error") return "error";
  return remaining <= 14 * 86400000 ? "expiring" : "active";
}
function cleanDescription(value: string) {
  return value
    .replace(
      /\b([A-Z]{2}\d{2})[A-Z0-9]{11,30}\b/g,
      (iban) => `${iban.slice(0, 2)}••${iban.slice(-4)}`,
    )
    .slice(0, 200);
}
export function bankFingerprint(
  t: Pick<
    Transaction,
    "accountId" | "type" | "date" | "amount" | "description" | "toAccountId"
  >,
) {
  return t.type === "transfer"
    ? [t.accountId, t.toAccountId, t.date, t.amount, "transfer"].join("|")
    : [t.accountId, t.type, t.date, t.amount, normalize(t.description)].join(
        "|",
      );
}
export interface BankImportRow {
  raw: BankTransaction;
  accountId: string;
  externalId?: string;
  counterpartyAccountId?: string;
}
export interface SyncResult {
  imported: number;
  duplicatesSkipped: number;
  pendingSkipped: number;
  needsReview: number;
  errors: string[];
}
export function mergeBankTransactions(
  existing: Transaction[],
  rows: BankImportRow[],
  rules: CategorizationRule[],
  connectionId: string,
) {
  const transactions: Transaction[] = existing.map((t) => ({
    ...t,
    externalIds: t.externalIds ? [...t.externalIds] : undefined,
  }));
  const result: SyncResult = {
    imported: 0,
    duplicatesSkipped: 0,
    pendingSkipped: 0,
    needsReview: 0,
    errors: [],
  };
  for (const row of rows) {
    const raw = row.raw;
    if (raw.status !== "BOOK") {
      result.pendingSkipped++;
      continue;
    }
    if (raw.transaction_amount?.currency !== "EUR") {
      result.errors.push(
        "Se omitió un movimiento en una divisa distinta de EUR.",
      );
      continue;
    }
    try {
      const amount = Math.abs(parseMoney(raw.transaction_amount.amount));
      if (amount === 0) throw Error("Importe cero");
      if (!["CRDT", "DBIT"].includes(raw.credit_debit_indicator))
        throw Error("Dirección desconocida");
      const income = raw.credit_debit_indicator === "CRDT";
      const description = cleanDescription(
        raw.remittance_information?.filter(Boolean).join(" ") ||
          (income ? raw.debtor?.name : raw.creditor?.name) ||
          "Movimiento bancario",
      );
      const category = categoryFor(description, rules);
      const tx: Transaction = {
        id: crypto.randomUUID(),
        accountId: row.accountId,
        type: income ? "income" : "expense",
        amount,
        date: parseDate(raw.booking_date || raw.value_date || ""),
        description,
        category: category || "Otros",
        source: "bank",
        bankStatus: "booked",
        connectionId,
        externalIds: row.externalId ? [row.externalId] : undefined,
        needsReview: !category,
      };
      const originalKey = bankFingerprint(tx);
      if (
        row.counterpartyAccountId &&
        row.counterpartyAccountId !== row.accountId
      ) {
        tx.type = "transfer";
        tx.accountId = income ? row.counterpartyAccountId : row.accountId;
        tx.toAccountId = income ? row.accountId : row.counterpartyAccountId;
        tx.category = "Transferencia";
        tx.needsReview = false;
      }
      const key = bankFingerprint(tx);
      let duplicate = row.externalId
        ? transactions.find((t) => t.externalIds?.includes(row.externalId!))
        : undefined;
      if (!duplicate)
        duplicate = transactions.find(
          (t) =>
            bankFingerprint(t) === key &&
            !(
              row.externalId &&
              t.source === "bank" &&
              t.externalIds?.some((id) => id.startsWith(row.accountId + ":"))
            ),
        );
      if (!duplicate && tx.type === "transfer") {
        const candidates = transactions.filter(
          (t) =>
            t.type === "transfer" &&
            t.accountId === tx.accountId &&
            t.toAccountId === tx.toAccountId &&
            t.amount === tx.amount &&
            !t.externalIds?.some((id) => id.startsWith(row.accountId + ":")) &&
            Math.abs(
              differenceInCalendarDays(parseISO(t.date), parseISO(tx.date)),
            ) <= 3,
        );
        if (candidates.length === 1) {
          duplicate = candidates[0];
          duplicate.needsReview = true;
        }
      }
      if (tx.type === "transfer") {
        const original = transactions.find(
          (t) =>
            bankFingerprint(t) === originalKey &&
            (!t.externalIds?.length ||
              (row.externalId && t.externalIds.includes(row.externalId))),
        );
        if (duplicate && original && duplicate !== original) {
          duplicate.externalIds = Array.from(
            new Set([
              ...(duplicate.externalIds || []),
              ...(original.externalIds || []),
            ]),
          );
          transactions.splice(transactions.indexOf(original), 1);
        } else if (!duplicate && original) duplicate = original;
        if (duplicate && duplicate.type !== "transfer") {
          Object.assign(duplicate, {
            type: "transfer",
            accountId: tx.accountId,
            toAccountId: tx.toAccountId,
            category: "Transferencia",
            needsReview: false,
          });
        }
      }
      if (duplicate) {
        if (row.externalId && !duplicate.externalIds?.includes(row.externalId))
          duplicate.externalIds = [
            ...(duplicate.externalIds || []),
            row.externalId,
          ];
        result.duplicatesSkipped++;
        continue;
      }
      transactions.push(tx);
      result.imported++;
      if (tx.needsReview) result.needsReview++;
    } catch {
      result.errors.push(
        "Se omitió un movimiento con fecha, importe o dirección no válidos.",
      );
    }
  }
  result.errors = Array.from(new Set(result.errors));
  return { transactions, result };
}
