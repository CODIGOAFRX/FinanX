import {
  addMonths,
  addDays,
  differenceInCalendarDays,
  endOfMonth,
  format,
  isValid,
  parse,
  parseISO,
  startOfMonth,
  subMonths,
} from "date-fns";
import { z } from "zod";

const cents = z.number().int().safe().min(-1e12).max(1e12);
const id = z.string().min(1).max(100);
const label = z.string().trim().min(1).max(120);
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => isValid(parseISO(v)) && format(parseISO(v), "yyyy-MM-dd") === v,
  );
export const accountSchema = z.object({
  id,
  name: label,
  institution: label,
  type: z.enum(["checking", "savings", "cash"]),
  opening: cents,
  openingDate: date,
  color: z.string().regex(/^#[0-9a-f]{6}$/i),
});
export const transactionSchema = z.object({
  id,
  accountId: id,
  toAccountId: id.optional(),
  type: z.enum(["income", "expense", "transfer"]),
  amount: cents.positive(),
  date,
  description: z.string().max(200),
  category: label,
  recurringId: id.optional(),
  fingerprint: z.string().max(300).optional(),
  source: z.enum(["manual", "csv", "bank"]).optional(),
  bankStatus: z.literal("booked").optional(),
  externalIds: z.array(z.string().max(200)).max(20).optional(),
  connectionId: id.optional(),
  needsReview: z.boolean().optional(),
});
export const ruleSchema = z.object({
  id,
  name: label,
  amount: cents.positive(),
  accountId: id,
  category: label,
  type: z.enum(["expense", "income"]),
  day: z.number().int().min(1).max(31),
  startDate: date,
  active: z.boolean(),
});
export const holdingSchema = z.object({
  id,
  name: label,
  ticker: label,
  kind: z.enum(["ETF", "Acciones", "Cripto", "Fondo"]),
  cost: cents.nonnegative(),
  value: cents.nonnegative(),
  updated: date,
});
export const goalSchema = z.object({
  id,
  name: label,
  target: cents.positive(),
  saved: cents.nonnegative(),
});
export const stateSchema = z
  .object({
    version: z.literal(1),
    customCategories: z.array(label).max(200).optional(),
    accounts: z.array(accountSchema).max(100),
    transactions: z.array(transactionSchema).max(20000),
    rules: z.array(ruleSchema).max(200),
    holdings: z.array(holdingSchema).max(200),
    budgets: z
      .array(z.object({ category: label, limit: cents.positive() }))
      .max(100),
    goals: z.array(goalSchema).max(100),
    settings: z.object({
      name: label,
      monthStart: z.number().int().min(1).max(28),
    }),
  })
  .superRefine((s, ctx) => {
    // Keep every possible intermediate sum inside the exact integer range.
    const magnitude = [
      ...s.accounts.map((a) => a.opening),
      ...s.transactions.map((t) => t.amount),
      ...s.holdings.flatMap((h) => [h.cost, h.value]),
    ].reduce(
      (sum, v) => sum + (Number.isSafeInteger(v) ? BigInt(Math.abs(v)) : 0n),
      0n,
    );
    if (magnitude > 900719925474099n)
      ctx.addIssue({
        code: "custom",
        message: "El volumen de importes supera el rango de cálculo exacto",
      });
    const occurrences = s.transactions
      .filter((t) => t.recurringId)
      .map((t) => `${t.recurringId}|${t.date}`);
    if (new Set(occurrences).size !== occurrences.length)
      ctx.addIssue({
        code: "custom",
        message: "Un cargo recurrente aparece duplicado",
      });
    const accountIds = new Set(s.accounts.map((a) => a.id));
    for (const key of [
      "accounts",
      "transactions",
      "rules",
      "holdings",
      "goals",
    ] as const)
      if (new Set(s[key].map((v) => v.id)).size !== s[key].length)
        ctx.addIssue({
          code: "custom",
          message: "Identificadores duplicados",
          path: [key],
        });
    s.transactions.forEach((t, i) => {
      if (
        !accountIds.has(t.accountId) ||
        (t.type === "transfer" &&
          (!t.toAccountId ||
            !accountIds.has(t.toAccountId) ||
            t.toAccountId === t.accountId))
      )
        ctx.addIssue({
          code: "custom",
          message: "Cuenta de movimiento no válida",
          path: ["transactions", i],
        });
    });
    s.rules.forEach((r, i) => {
      if (!accountIds.has(r.accountId))
        ctx.addIssue({
          code: "custom",
          message: "Cuenta de recurrente no válida",
          path: ["rules", i],
        });
    });
  });
export type FinanceState = z.infer<typeof stateSchema>;
export type Account = z.infer<typeof accountSchema>;
export type Transaction = z.infer<typeof transactionSchema>;
export type RecurringRule = z.infer<typeof ruleSchema>;
export type Holding = z.infer<typeof holdingSchema>;
export const categories = [
  "Alimentación",
  "Vivienda",
  "Transporte",
  "Ocio",
  "Compras",
  "Salud",
  "Suscripciones",
  "Nómina",
  "Freelance",
  "Otros",
];
export function availableCategories(state: FinanceState) {
  return Array.from(
    new Set([
      ...categories,
      ...(state.customCategories || []),
      ...state.transactions
        .filter((t) => t.type !== "transfer")
        .map((t) => t.category),
      ...state.budgets.map((b) => b.category),
      ...state.rules.map((r) => r.category),
    ]),
  );
}
export function resolveCategory(state: FinanceState, raw: string) {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) throw new Error("Escribe un nombre para la categoría.");
  if (name.length > 120)
    throw new Error("El nombre no puede superar 120 caracteres.");
  return (
    availableCategories(state).find(
      (c) => c.toLocaleLowerCase("es") === name.toLocaleLowerCase("es"),
    ) || name
  );
}
export function rememberCategory(
  state: FinanceState,
  category: string,
): FinanceState {
  if (
    categories.includes(category) ||
    state.customCategories?.includes(category)
  )
    return state;
  if ((state.customCategories?.length || 0) >= 200)
    throw new Error("Ya tienes 200 categorías personalizadas.");
  return {
    ...state,
    customCategories: [...(state.customCategories || []), category],
  };
}
export const categoryColors = [
  "#7b9778",
  "#243e31",
  "#c3ab78",
  "#9faeb3",
  "#b28e76",
  "#9a92ad",
  "#6e8b9e",
  "#88a785",
  "#a6b985",
  "#b9b9af",
];
export function money(value: number, decimals = true) {
  return new Intl.NumberFormat("es-ES", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: decimals ? 2 : 0,
    maximumFractionDigits: decimals ? 2 : 0,
  }).format(value / 100);
}
export function parseMoney(raw: string): number {
  let s = raw.trim().replace(/\s|€/g, "");
  if (/^\(.*\)$/.test(s)) s = "-" + s.slice(1, -1);
  if (!/^-?[\d.,]+$/.test(s))
    throw new Error("Introduce un importe válido. Ejemplo: 12,50");
  if (s.includes(",") && s.includes(".")) {
    const decimal = s.lastIndexOf(",") > s.lastIndexOf(".") ? "," : ".";
    const grouping = decimal === "," ? "." : ",";
    const [whole, fraction] = s.split(decimal);
    if (
      fraction === undefined ||
      !/^\d{1,2}$/.test(fraction) ||
      !new RegExp("^-?\\d{1,3}(\\" + grouping + "\\d{3})+$").test(whole)
    )
      throw new Error("Formato de importe no válido");
    s = whole.split(grouping).join("") + "." + fraction;
  } else s = s.replace(",", ".");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s))
    throw new Error("Usa como máximo dos decimales");
  const negative = s.startsWith("-");
  const [whole, fraction = ""] = s.replace("-", "").split(".");
  const result =
    (Number(whole) * 100 + Number(fraction.padEnd(2, "0"))) *
    (negative ? -1 : 1);
  if (!Number.isSafeInteger(result) || Math.abs(result) > 1e12)
    throw new Error("Importe demasiado grande");
  return result;
}
export function today() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  return `${parts.find((p) => p.type === "year")!.value}-${parts.find((p) => p.type === "month")!.value}-${parts.find((p) => p.type === "day")!.value}`;
}
export const iso = (d: Date) => format(d, "yyyy-MM-dd");
export function periodFor(reference: string, startDay = 1) {
  let start = addDays(startOfMonth(parseISO(reference)), startDay - 1);
  if (iso(start) > reference) start = subMonths(start, 1);
  const end = addDays(addMonths(start, 1), -1);
  return {
    start: iso(start),
    end: iso(end),
    days: differenceInCalendarDays(end, start) + 1,
  };
}
export function totals(txs: Transaction[], start: string, end: string) {
  let income = 0,
    expense = 0;
  for (const t of txs)
    if (t.date >= start && t.date <= end) {
      if (t.type === "income") income += t.amount;
      if (t.type === "expense") expense += t.amount;
    }
  return { income, expense, net: income - expense };
}
export function comparison(
  txs: Transaction[],
  reference: string,
  startDay = 1,
) {
  const p = periodFor(reference, startDay),
    prev = periodFor(iso(addDays(parseISO(p.start), -1)), startDay);
  const elapsed = Math.min(
    p.days,
    Math.max(
      1,
      differenceInCalendarDays(parseISO(reference), parseISO(p.start)) + 1,
    ),
  );
  const prevEnd = iso(
    addDays(parseISO(prev.start), Math.min(elapsed, prev.days) - 1),
  );
  const current = totals(txs, p.start, reference),
    previous = totals(txs, prev.start, prevEnd);
  return {
    current,
    previous,
    delta: current.expense - previous.expense,
    percent: previous.expense
      ? ((current.expense - previous.expense) / previous.expense) * 100
      : null,
    elapsed,
    remaining: p.days - elapsed,
    truncated: elapsed > prev.days,
    period: p,
  };
}
export function balance(a: Account, txs: Transaction[], asOf = today()) {
  return txs
    .filter((t) => t.date >= a.openingDate && t.date <= asOf)
    .reduce(
      (v, t) =>
        v +
        (t.accountId === a.id
          ? t.type === "income"
            ? t.amount
            : -t.amount
          : 0) +
        (t.type === "transfer" && t.toAccountId === a.id ? t.amount : 0),
      a.opening,
    );
}
export function occurrences(rule: RecurringRule, from: string, to: string) {
  if (!rule.active) return [];
  const result: string[] = [];
  let month = startOfMonth(parseISO(from));
  while (iso(month) <= to) {
    const d = iso(
      addDays(
        month,
        Math.min(rule.day, Number(format(endOfMonth(month), "d"))) - 1,
      ),
    );
    if (d >= from && d <= to && d >= rule.startDate) result.push(d);
    month = addMonths(month, 1);
  }
  return result;
}
export function materialize(s: FinanceState, asOf = today()): FinanceState {
  const txs = [...s.transactions];
  for (const r of s.rules)
    for (const d of occurrences(r, r.startDate, asOf))
      if (!txs.some((t) => t.recurringId === r.id && t.date === d))
        txs.push({
          id: `rec-${r.id}-${d}`,
          accountId: r.accountId,
          amount: r.amount,
          date: d,
          description: r.name,
          category: r.category,
          type: r.type,
          recurringId: r.id,
        });
  return txs.length === s.transactions.length ? s : { ...s, transactions: txs };
}
export function pendingFixed(s: FinanceState, asOf: string, end: string) {
  return s.rules
    .filter((r) => r.type === "expense")
    .reduce(
      (sum, r) =>
        sum +
        occurrences(r, iso(addDays(parseISO(asOf), 1)), end).length * r.amount,
      0,
    );
}
export function parseDate(raw: string) {
  for (const f of ["yyyy-MM-dd", "dd/MM/yyyy", "dd-MM-yyyy"]) {
    const d = parse(raw.trim(), f, new Date());
    if (isValid(d) && format(d, f) === raw.trim()) return iso(d);
  }
  throw new Error("Fecha no válida");
}
export function fingerprint(
  t: Pick<
    Transaction,
    "date" | "amount" | "description" | "type" | "accountId"
  >,
) {
  return [
    t.accountId,
    t.date,
    t.type,
    t.amount,
    t.description.trim().toLocaleLowerCase("es").replace(/\s+/g, " "),
  ].join("|");
}
export function emptyState(): FinanceState {
  return {
    version: 1,
    accounts: [],
    transactions: [],
    rules: [],
    holdings: [],
    budgets: [],
    goals: [],
    settings: { name: "Mi espacio", monthStart: 1 },
  };
}
