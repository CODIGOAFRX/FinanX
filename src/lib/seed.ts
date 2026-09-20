import { addDays, addMonths, format, parseISO, startOfMonth } from "date-fns";
import { emptyState, iso, today, type FinanceState } from "./domain";
export function demoState(): FinanceState {
  const now = today(),
    month = startOfMonth(parseISO(now));
  const s = emptyState();
  s.settings.name = "Explorador";
  s.accounts = [
    {
      id: "bbva",
      name: "Cuenta del día a día",
      institution: "BBVA",
      type: "checking",
      opening: 356820,
      openingDate: iso(addMonths(month, -6)),
      color: "#263e4f",
    },
    {
      id: "tr",
      name: "Colchón de tranquilidad",
      institution: "Trade Republic",
      type: "savings",
      opening: 900000,
      openingDate: iso(addMonths(month, -6)),
      color: "#2e4034",
    },
    {
      id: "revolut",
      name: "Planes y escapadas",
      institution: "Revolut",
      type: "checking",
      opening: 84500,
      openingDate: iso(addMonths(month, -6)),
      color: "#766953",
    },
  ];
  for (let m = -5; m <= 0; m++) {
    const base = addMonths(month, m),
      date = (d: number) => iso(addDays(base, d - 1));
    const add = (
      day: number,
      amount: number,
      description: string,
      category: string,
      type: "income" | "expense" = "expense",
      accountId = "bbva",
    ) => {
      if (date(day) <= now)
        s.transactions.push({
          id: `seed-${m}-${s.transactions.length}`,
          accountId,
          type,
          amount,
          date: date(day),
          description,
          category,
        });
    };
    add(1, 285000, "Nómina · Estudio Norte", "Nómina", "income");
    add(
      2,
      72000,
      "Alquiler de septiembre".replace("septiembre", format(base, "MM")),
      "Vivienda",
    );
    add(5, 32000, "Proyecto de diseño web", "Freelance", "income");
    for (let d = 3; d <= 28; d += 4) {
      add(
        d,
        3800 + ((d * 127 + Math.abs(m) * 311) % 3500),
        "Mercadona",
        "Alimentación",
      );
      add(d + 1, 1450 + ((d * 63) % 2100), "Café y compañía", "Ocio");
    }
    add(7, 3599, "Abono de transporte", "Transporte");
    add(11, 6500, "Electricidad", "Vivienda");
    add(14, 12900 + (m < 0 ? 12000 : 0), "Uniqlo", "Compras");
    add(17, 2800, "Farmacia", "Salud");
    add(9, 1099, "Spotify Premium", "Suscripciones");
    if (date(6) <= now)
      s.transactions.push({
        id: `transfer-${m}`,
        accountId: "bbva",
        toAccountId: "tr",
        type: "transfer",
        amount: 40000,
        date: date(6),
        description: "Para mi yo del futuro",
        category: "Transferencia",
      });
  }
  s.rules = [
    {
      id: "rent",
      name: "Alquiler",
      amount: 72000,
      accountId: "bbva",
      category: "Vivienda",
      type: "expense",
      day: 2,
      startDate: iso(addMonths(month, 1)),
      active: true,
    },
    {
      id: "internet",
      name: "Fibra + móvil",
      amount: 3500,
      accountId: "bbva",
      category: "Vivienda",
      type: "expense",
      day: 24,
      startDate: iso(month),
      active: true,
    },
    {
      id: "netflix",
      name: "Netflix",
      amount: 1399,
      accountId: "revolut",
      category: "Suscripciones",
      type: "expense",
      day: 26,
      startDate: iso(month),
      active: true,
    },
    {
      id: "gym",
      name: "Gimnasio",
      amount: 2990,
      accountId: "bbva",
      category: "Salud",
      type: "expense",
      day: 28,
      startDate: iso(month),
      active: true,
    },
  ];
  s.holdings = [
    {
      id: "vwce",
      name: "Vanguard FTSE All-World",
      ticker: "VWCE",
      kind: "ETF",
      cost: 780000,
      value: 876450,
      updated: now,
    },
    {
      id: "sp500",
      name: "iShares Core S&P 500",
      ticker: "SXR8",
      kind: "ETF",
      cost: 320000,
      value: 367820,
      updated: now,
    },
    {
      id: "btc",
      name: "Bitcoin",
      ticker: "BTC",
      kind: "Cripto",
      cost: 80000,
      value: 92450,
      updated: now,
    },
  ];
  s.budgets = [
    { category: "Alimentación", limit: 40000 },
    { category: "Ocio", limit: 18000 },
    { category: "Compras", limit: 25000 },
    { category: "Transporte", limit: 8000 },
  ];
  s.goals = [
    {
      id: "emergency",
      name: "Fondo de emergencia",
      target: 1500000,
      saved: 1140000,
    },
    { id: "japan", name: "Un verano en Japón", target: 400000, saved: 145000 },
  ];
  return s;
}
