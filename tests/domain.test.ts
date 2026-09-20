import { describe, expect, it } from "vitest";
import {
  balance,
  comparison,
  emptyState,
  materialize,
  occurrences,
  parseDate,
  parseMoney,
  periodFor,
  stateSchema,
  totals,
  fingerprint,
  type Account,
  type RecurringRule,
  type Transaction,
} from "../src/lib/domain";
const a: Account = {
  id: "a",
  name: "Cuenta",
  institution: "Banco",
  type: "checking",
  opening: 10000,
  openingDate: "2026-01-01",
  color: "#123456",
};
const rule: RecurringRule = {
  id: "r",
  name: "Alquiler",
  accountId: "a",
  category: "Vivienda",
  type: "expense",
  amount: 5000,
  day: 31,
  startDate: "2026-01-01",
  active: true,
};
const tx = (data: Partial<Transaction> = {}): Transaction => ({
  id: crypto.randomUUID(),
  type: "expense",
  accountId: "a",
  amount: 100,
  date: "2026-09-20",
  category: "Otros",
  description: "Prueba",
  ...data,
});
describe("Dinero en céntimos", () => {
  it.each([
    ["12,50", 1250],
    ["12.50", 1250],
    ["1.234,56", 123456],
    ["1,234.56", 123456],
    ["-45,20", -4520],
    ["(45,20)", -4520],
    ["0", 0],
  ])("parsea %s exactamente", (input, value) =>
    expect(parseMoney(input)).toBe(value),
  );
  it("suma décimas sin redondear", () =>
    expect(parseMoney("0.1") + parseMoney("0.2")).toBe(30));
  it.each([
    "",
    "abc",
    "1.234",
    "1,2,3",
    "1.23,45",
    "Infinity",
    "1000000000000000",
  ])("rechaza %s", (v) => expect(() => parseMoney(v)).toThrow());
});
describe("Periodos comparables", () => {
  it("mes natural", () =>
    expect(periodFor("2026-09-20")).toEqual({
      start: "2026-09-01",
      end: "2026-09-30",
      days: 30,
    }));
  it("periodo de nómina", () => {
    expect(periodFor("2026-03-10", 25)).toEqual({
      start: "2026-02-25",
      end: "2026-03-24",
      days: 28,
    });
    expect(comparison([], "2026-03-10", 25).elapsed).toBe(14);
  });
  it("cruza año", () =>
    expect(periodFor("2026-01-02", 25).start).toBe("2025-12-25"));
  it("año bisiesto", () => expect(periodFor("2028-02-10").days).toBe(29));
  it("recorta al periodo anterior", () => {
    const c = comparison([], "2026-03-31");
    expect(c.truncated).toBe(true);
    expect(c.percent).toBeNull();
  });
  it("no incluye días futuros", () => {
    const c = comparison(
      [tx({ date: "2026-09-21" }), tx({ date: "2026-08-21" })],
      "2026-09-20",
    );
    expect(c.current.expense).toBe(0);
    expect(c.previous.expense).toBe(0);
  });
});
describe("Transferencias y saldos", () => {
  it("no altera flujos ni saldo global", () => {
    const t = tx({ type: "transfer", toAccountId: "b", amount: 5000 });
    expect(totals([t], "2026-09-01", "2026-09-30")).toEqual({
      income: 0,
      expense: 0,
      net: 0,
    });
    const b = { ...a, id: "b", opening: 0 };
    expect(balance(a, [t], "2026-09-20")).toBe(5000);
    expect(balance(b, [t], "2026-09-20")).toBe(5000);
  });
  it("ignora movimientos anteriores al saldo inicial y futuros", () =>
    expect(
      balance(
        a,
        [tx({ date: "2025-12-31" }), tx({ date: "2027-01-01" })],
        "2026-09-20",
      ),
    ).toBe(10000));
  it("rechaza cuenta destino igual o inexistente", () => {
    const s = {
      ...emptyState(),
      accounts: [a],
      transactions: [tx({ type: "transfer", toAccountId: "a" })],
    };
    expect(stateSchema.safeParse(s).success).toBe(false);
  });
});
describe("Recurrencias", () => {
  it("recorta al 30, 28 y 29", () => {
    expect(occurrences(rule, "2026-04-01", "2026-04-30")).toEqual([
      "2026-04-30",
    ]);
    expect(occurrences(rule, "2026-02-01", "2026-02-28")).toEqual([
      "2026-02-28",
    ]);
    expect(occurrences(rule, "2028-02-01", "2028-02-29")).toEqual([
      "2028-02-29",
    ]);
  });
  it("no duplica cargos al abrir dos veces", () => {
    const s = { ...emptyState(), accounts: [a], rules: [rule] };
    const once = materialize(s, "2026-03-31");
    expect(once.transactions).toHaveLength(3);
    expect(materialize(once, "2026-03-31")).toBe(once);
  });
  it("no genera reglas pausadas ni antes de su inicio", () => {
    expect(
      occurrences({ ...rule, active: false }, "2026-01-01", "2026-03-31"),
    ).toEqual([]);
    expect(
      occurrences(
        { ...rule, startDate: "2026-03-01" },
        "2026-01-01",
        "2026-02-28",
      ),
    ).toEqual([]);
  });
});
describe("Importación e integridad", () => {
  it.each(["20/09/2026", "2026-09-20", "20-09-2026"])("normaliza %s", (s) =>
    expect(parseDate(s)).toBe("2026-09-20"),
  );
  it("rechaza fechas inexistentes", () =>
    expect(() => parseDate("31/02/2026")).toThrow());
  it("no confunde cuenta ni dirección en la huella", () => {
    const base = tx();
    expect(fingerprint(base)).not.toBe(
      fingerprint({ ...base, accountId: "b" }),
    );
    expect(fingerprint(base)).not.toBe(
      fingerprint({ ...base, type: "income" }),
    );
    expect(fingerprint({ ...base, description: "  CAFÉ  uno " })).toBe(
      fingerprint({ ...base, description: "café uno" }),
    );
  });
  it("rechaza ids duplicados e importes decimales", () => {
    expect(
      stateSchema.safeParse({ ...emptyState(), accounts: [a, a] }).success,
    ).toBe(false);
    expect(
      stateSchema.safeParse({
        ...emptyState(),
        accounts: [a],
        transactions: [tx({ amount: 1.5 })],
      }).success,
    ).toBe(false);
  });
});
