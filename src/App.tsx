import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { addDays, addMonths, format, parseISO } from "date-fns";
import { es } from "date-fns/locale";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeftRight,
  ArrowRight,
  Bell,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Download,
  Eye,
  EyeOff,
  Flame,
  LayoutDashboard,
  Link2,
  Leaf,
  LogIn,
  LogOut,
  Menu,
  MoreHorizontal,
  Plus,
  Repeat2,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Target,
  Trash2,
  TrendingUp,
  Upload,
  Wallet,
  X,
  Pencil,
  CreditCard,
  ShoppingBag,
  Coffee,
  Home,
  Car,
  Heart,
  CircleDollarSign,
  type LucideIcon,
} from "lucide-react";
import {
  balance,
  categories,
  categoryColors,
  comparison,
  emptyState,
  iso,
  materialize,
  money,
  occurrences,
  pendingFixed,
  periodFor,
  stateSchema,
  today,
  totals,
  type Account,
  type FinanceState,
  type Holding,
  type RecurringRule,
  type Transaction,
} from "./lib/domain";
import { useFinance } from "./lib/store";
import { demoState } from "./lib/seed";
import { Empty, Field, Modal, PanelTitle, download } from "./components";
import {
  EntityForm,
  GoalContribution,
  LoginForm,
  TransactionForm,
} from "./forms";
import ImportView from "./ImportView";
import BankingView, { BankAlerts, ReviewView } from "./BankingView";

const navigation: [string, string, LucideIcon][] = [
  ["overview", "Vista general", LayoutDashboard],
  ["transactions", "Movimientos", ArrowLeftRight],
  ["accounts", "Cuentas", Wallet],
  ["investments", "Inversiones", TrendingUp],
  ["budgets", "Presupuestos", Target],
  ["recurring", "Recurrentes", Repeat2],
  ["analysis", "Análisis", SlidersHorizontal],
  ["banks", "Bancos conectados", Link2],
  ["review", "Por revisar", Bell],
];
const titles: Record<string, [string, string]> = {
  overview: ["Tu dinero, con perspectiva.", "Todo en su sitio. Tú, a lo tuyo."],
  transactions: [
    "Cada movimiento cuenta.",
    "Los pequeños apuntes cuentan la historia completa.",
  ],
  accounts: ["Todo conectado.", "Una vista clara de dónde está tu dinero."],
  investments: [
    "Piensa en el largo plazo.",
    "Tu cartera, sin el ruido del mercado.",
  ],
  budgets: [
    "Dale intención a tu dinero.",
    "Espacio para lo de hoy. Planes para lo de mañana.",
  ],
  recurring: [
    "Una vez. Y listo.",
    "Lo que se repite no debería quitarte tiempo.",
  ],
  analysis: ["Entiende el porqué.", "Las cifras tienen algo que contarte."],
  import: ["Tu historia, al día.", "Tu Excel merece una jubilación."],
  settings: ["A tu manera.", "Un espacio que se adapta a ti."],
  banks: [
    "Tu banco, más cerca.",
    "Conecta solo lo que quieras. Conserva siempre el control.",
  ],
  review: [
    "Cada apunte, en su sitio.",
    "Enseña una categoría una vez. FinanX la recuerda.",
  ],
};
const icons: Record<string, LucideIcon> = {
  Alimentación: ShoppingBag,
  Vivienda: Home,
  Transporte: Car,
  Ocio: Coffee,
  Salud: Heart,
  Suscripciones: Repeat2,
  Nómina: CircleDollarSign,
};
const colorFor = (category: string) =>
  categoryColors[
    Math.max(0, categories.indexOf(category)) % categoryColors.length
  ];
type EntityKind = "account" | "holding" | "rule" | "budget" | "goal";
type Dialog =
  | { type: "transaction"; initial?: Transaction }
  | {
      type: "entity";
      kind: EntityKind;
      initial?: Account | Holding | RecurringRule;
      budget?: FinanceState["budgets"][number];
    }
  | { type: "login" }
  | { type: "goal"; goal: FinanceState["goals"][number] }
  | {
      type: "confirm";
      title: string;
      body: string;
      action: () => Promise<void>;
    }
  | { type: "help" }
  | null;
export default function App() {
  const [toast, setToast] = useState("");
  const lastToast = useRef("");
  if (toast) lastToast.current = toast;
  const notify = useCallback((s: string) => setToast(s), []);
  const { state, user, ready, saving, update, login, logout, reload } =
    useFinance(notify);
  const [page, setPage] = useState(() => location.hash.slice(1) || "overview"),
    [menu, setMenu] = useState(false),
    [dialog, setDialog] = useState<Dialog>(null),
    [hidden, setHidden] = useState(false),
    [offset, setOffset] = useState(0),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all"),
    [accountFilter, setAccountFilter] = useState("all"),
    [limit, setLimit] = useState(25);
  const now = today();
  const reference =
    offset === 0
      ? now
      : iso(
          addDays(
            addMonths(
              parseISO(periodFor(now, state.settings.monthStart).start),
              offset + 1,
            ),
            -1,
          ),
        );
  const stats = useMemo(
    () => comparison(state.transactions, reference, state.settings.monthStart),
    [state.transactions, reference, state.settings.monthStart],
  );
  const monthTransactions = state.transactions.filter(
    (t) => t.date >= stats.period.start && t.date <= stats.period.end,
  );
  const balances = state.accounts.map((a) => ({
    ...a,
    balance: balance(a, state.transactions, now),
  }));
  const cash = balances.reduce((n, a) => n + a.balance, 0),
    invested = state.holdings.reduce((n, h) => n + h.value, 0),
    cost = state.holdings.reduce((n, h) => n + h.cost, 0),
    total = cash + invested;
  const pending = pendingFixed(state, reference, stats.period.end);
  const spent = Object.entries(
    monthTransactions
      .filter((t) => t.type === "expense" && t.date <= reference)
      .reduce<Record<string, number>>(
        (v, t) => ({ ...v, [t.category]: (v[t.category] || 0) + t.amount }),
        {},
      ),
  ).sort((a, b) => b[1] - a[1]);
  const formatted = (v: number, decimals = true) =>
    hidden ? "••••••" : money(v, decimals);
  const go = useCallback((p: string) => {
    setPage(p);
    location.hash = p;
    setMenu(false);
    window.scrollTo({ top: 0 });
  }, []);
  useEffect(() => {
    const onHash = () => setPage(location.hash.slice(1) || "overview");
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(""), 4500);
      return () => clearTimeout(timer);
    }
  }, [toast]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() === "n" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !dialog &&
        !(
          e.target instanceof HTMLElement &&
          e.target.closest("input,textarea,select,[contenteditable]")
        )
      ) {
        e.preventDefault();
        setDialog({ type: "transaction" });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [dialog]);
  useEffect(() => {
    if (ready) {
      const next = materialize(state, now);
      if (next !== state) void update(() => next);
    }
  }, [state.rules, ready, user]);
  const chart = useMemo(() => {
    const prev = periodFor(
      iso(addDays(parseISO(stats.period.start), -1)),
      state.settings.monthStart,
    );
    return Array.from({ length: stats.period.days }, (_, i) => {
      const d = iso(addDays(parseISO(stats.period.start), i)),
        pd = iso(addDays(parseISO(prev.start), i));
      return {
        day: i + 1,
        current:
          d <= reference
            ? totals(state.transactions, stats.period.start, d).expense / 100
            : null,
        previous:
          pd <= prev.end
            ? totals(state.transactions, prev.start, pd).expense / 100
            : null,
      };
    });
  }, [
    stats.period.start,
    state.transactions,
    state.settings.monthStart,
    reference,
  ]);
  const recent = [...monthTransactions]
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date));
  const filtered = recent.filter(
    (t) =>
      (filter === "all" || t.type === filter) &&
      (accountFilter === "all" ||
        t.accountId === accountFilter ||
        t.toAccountId === accountFilter) &&
      `${t.description} ${t.category}`
        .toLocaleLowerCase("es")
        .includes(search.toLocaleLowerCase("es")),
  );
  function confirm(title: string, body: string, action: () => Promise<void>) {
    setDialog({ type: "confirm", title, body, action });
  }
  function entity(
    kind: EntityKind,
    initial?: Account | Holding | RecurringRule,
  ) {
    setDialog({ type: "entity", kind, initial });
  }
  function transactionRows(txs: Transaction[]) {
    return txs.length ? (
      <div className="transaction-list">
        {txs.map((t) => {
          const Icon =
            t.type === "transfer"
              ? ArrowLeftRight
              : icons[t.category] || ShoppingBag;
          return (
            <div className="transaction-row" key={t.id}>
              <span
                className="transaction-icon"
                style={{
                  background: colorFor(t.category) + "18",
                  color: colorFor(t.category),
                }}
              >
                <Icon size={18} strokeWidth={1.6} />
              </span>
              <button
                className="transaction-description"
                onClick={() => setDialog({ type: "transaction", initial: t })}
              >
                <strong>{t.description || t.category}</strong>
                <span>
                  {t.category} <i>·</i>{" "}
                  {
                    state.accounts.find((a) => a.id === t.accountId)
                      ?.institution
                  }
                </span>
              </button>
              <span className="transaction-date">
                {format(parseISO(t.date), "d MMM", { locale: es })}
              </span>
              <b
                className={`transaction-amount ${t.type === "income" ? "positive" : ""}`}
              >
                {t.type === "expense" ? "−" : t.type === "income" ? "+" : ""}
                {formatted(t.amount)}
              </b>
              {page === "transactions" && (
                <button
                  className="icon-button delete-button"
                  aria-label={`Eliminar ${t.description || t.category}`}
                  onClick={() =>
                    confirm(
                      "¿Eliminar movimiento?",
                      t.recurringId
                        ? "Es un movimiento recurrente. Para que no reaparezca, se pausará también su regla."
                        : t.source === "bank"
                          ? "Se eliminará de FinanX, pero el banco puede volver a enviarlo en la próxima sincronización."
                          : "El saldo y los totales se actualizarán al eliminarlo.",
                      async () => {
                        if (
                          await update((s) => ({
                            ...s,
                            transactions: s.transactions.filter(
                              (v) => v.id !== t.id,
                            ),
                            rules: t.recurringId
                              ? s.rules.map((r) =>
                                  r.id === t.recurringId
                                    ? { ...r, active: false }
                                    : r,
                                )
                              : s.rules,
                          }))
                        )
                          setDialog(null);
                      },
                    )
                  }
                >
                  <Trash2 size={15} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    ) : (
      <Empty
        title="Aquí empieza tu historia."
        body="Añade tu primer movimiento o importa un CSV de tu banco."
        action="Añadir movimiento"
        onClick={() => setDialog({ type: "transaction" })}
      />
    );
  }
  const monthSelector = (
    <div className="month-selector">
      <button
        className="icon-button"
        aria-label="Periodo anterior"
        onClick={() => setOffset((v) => v - 1)}
      >
        <ChevronLeft size={16} />
      </button>
      <span>
        {format(parseISO(stats.period.start), "MMMM yyyy", { locale: es })}
        {state.settings.monthStart !== 1 && (
          <small>
            {format(parseISO(stats.period.start), "d MMM", { locale: es })} —{" "}
            {format(parseISO(stats.period.end), "d MMM", { locale: es })}
          </small>
        )}
      </span>
      <button
        className="icon-button"
        aria-label="Periodo siguiente"
        disabled={offset >= 0}
        onClick={() => setOffset((v) => v + 1)}
      >
        <ChevronRight size={16} />
      </button>
    </div>
  );
  const chartPanel = (
    <section className="panel evolution">
      <PanelTitle
        label="CADA DÍA, UN POCO MÁS CLARO"
        title="Tu ritmo de gasto"
        action="Ver análisis"
        onClick={() => go("analysis")}
      />
      <div className="chart-legend">
        <span>
          <i style={{ background: "#2e523d" }} />
          Este periodo
        </span>
        <span>
          <i style={{ background: "#b8bbb2" }} />
          Periodo anterior
        </span>
        <span className="legend-unit">Gasto acumulado · €</span>
      </div>
      <div
        className="main-chart"
        role="img"
        aria-label="Gráfico de gastos acumulados del periodo actual y anterior"
      >
        {hidden ? (
          <div className="empty">Importes ocultos</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart
              data={chart}
              margin={{ top: 15, right: 5, left: -20, bottom: 0 }}
            >
              <defs>
                <linearGradient id="spending" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#aac29a" stopOpacity={0.45} />
                  <stop offset="100%" stopColor="#aac29a" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid
                vertical={false}
                stroke="#e9eae3"
                strokeDasharray="3 5"
              />
              <XAxis
                dataKey="day"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: "#8a8b82" }}
                ticks={[1, 5, 10, 15, 20, 25, stats.period.days]}
                tickMargin={10}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: 11, fill: "#8a8b82" }}
                tickFormatter={(v) => `${v.toLocaleString("es-ES")}`}
              />
              <Tooltip
                formatter={(v, name) => [
                  money(Number(v) * 100),
                  name === "current" ? "Este periodo" : "Periodo anterior",
                ]}
                labelFormatter={(v) => `Día ${v}`}
                contentStyle={{
                  border: "1px solid #e5e6de",
                  borderRadius: 10,
                  fontSize: 12,
                }}
              />
              <Area
                type="monotone"
                dataKey="previous"
                stroke="#b3b9ad"
                strokeDasharray="4 5"
                fill="transparent"
                strokeWidth={1.5}
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="current"
                stroke="#2e523d"
                fill="url(#spending)"
                strokeWidth={2.5}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="chart-footer">
        <span className="insight-icon">
          <Sparkles size={16} />
        </span>
        <p>
          {stats.previous.expense === 0 ? (
            "Cada apunte te ayuda a conocer mejor tus hábitos."
          ) : (
            <>
              Llevas{" "}
              <strong>
                {formatted(Math.abs(stats.delta))}{" "}
                {stats.delta <= 0 ? "menos" : "más"}
              </strong>{" "}
              de gasto que en los mismos{" "}
              {Math.min(
                stats.elapsed,
                periodFor(
                  iso(addDays(parseISO(stats.period.start), -1)),
                  state.settings.monthStart,
                ).days,
              )}{" "}
              días del periodo anterior.
            </>
          )}
          {stats.truncated
            ? " Comparativa recortada: el periodo anterior fue más corto."
            : ""}
        </p>
      </div>
    </section>
  );
  const breakdown = (
    <section className="panel breakdown">
      <PanelTitle label="EL MAPA DE TUS GASTOS" title="¿Dónde va tu dinero?" />
      {spent.length ? (
        <>
          <div className="donut-wrap">
            <div
              className="donut"
              style={{
                background: `conic-gradient(${(() => {
                  let n = 0;
                  return spent
                    .map(([c, v]) => {
                      const start = n;
                      n += (v / stats.current.expense) * 100;
                      return `${colorFor(c)} ${start}% ${n}%`;
                    })
                    .join(",");
                })()})`,
              }}
            >
              <div>
                <span>Total gastado</span>
                <strong>{formatted(stats.current.expense, false)}</strong>
                <small>este periodo</small>
              </div>
            </div>
          </div>
          <div className="category-legend">
            {spent.slice(0, 5).map(([c, v]) => (
              <div key={c}>
                <i style={{ background: colorFor(c) }} />
                <span>{c}</span>
                <b>{formatted(v, false)}</b>
                <small>{Math.round((v / stats.current.expense) * 100)}%</small>
              </div>
            ))}
          </div>
        </>
      ) : (
        <Empty
          title="Sin gastos aún"
          body="Tu distribución por categorías aparecerá aquí."
        />
      )}
    </section>
  );
  if (!ready)
    return (
      <div className="loading">
        <span className="brand">
          FinanX
        </span>
        <p>Preparando tu perspectiva…</p>
      </div>
    );
  return (
    <div className={`app ${hidden ? "amounts-hidden" : ""}`}>
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <a className="brand" href="#overview" onClick={() => go("overview")}>
          FinanX
        </a>
        <span className="brand-caption">UN POCO MÁS DE CLARIDAD.</span>
        <button
          className="workspace"
          onClick={() => (user ? go("settings") : setDialog({ type: "login" }))}
        >
          <span className="avatar">{user ? user[0].toUpperCase() : "P"}</span>
          <span>
            <strong>{user ? state.settings.name : "Espacio de prueba"}</strong>
            <small>
              <i />
              {user ? "Cuenta privada" : "Modo explorador"}
            </small>
          </span>
          <MoreHorizontal size={17} />
        </button>
        <p className="nav-label">TU DINERO</p>
        <nav aria-label="Navegación principal" data-barra="principal">
          {navigation.map(([id, label, Icon]) => (
            <button
              key={id}
              onClick={() => go(id)}
              className={page === id ? "active" : ""}
              aria-current={page === id ? "page" : undefined}
            >
              <Icon size={18} strokeWidth={1.65} />
              <span>{label}</span>
              {page === id && <span className="nav-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-note">
            <Leaf size={20} strokeWidth={1.4} />
            <h3>
              Menos ruido.
              <br />
              Más control.
            </h3>
            <p>Tu futuro empieza en las pequeñas decisiones de hoy.</p>
          </div>
          <nav aria-label="Herramientas" data-barra="herramientas">
            <button
              className={page === "import" ? "active" : ""}
              aria-current={page === "import" ? "page" : undefined}
              onClick={() => go("import")}
            >
              <Upload size={17} />
              Importar CSV
            </button>
            <button
              className={page === "settings" ? "active" : ""}
              aria-current={page === "settings" ? "page" : undefined}
              onClick={() => go("settings")}
            >
              <Settings2 size={17} />
              Ajustes
            </button>
          </nav>
          <a
            className="portfolio-link"
            href="https://www.pedrogomez.dev"
            target="_blank"
            rel="noreferrer"
          >
            Hecho por Pedro Gómez <ArrowUpRight size={14} />
          </a>
        </div>
      </aside>
      {menu && (
        <button
          className="menu-overlay"
          aria-label="Cerrar menú"
          onClick={() => setMenu(false)}
        />
      )}
      <div className="main-shell">
        <header className="topbar">
          <div>
            <button
              className="icon-button mobile-menu"
              aria-label="Abrir menú"
              onClick={() => setMenu(!menu)}
            >
              <Menu size={21} />
            </button>
            <span className="breadcrumb">
              Mi espacio <span>/</span>{" "}
              <strong>
                {navigation.find((n) => n[0] === page)?.[1] ||
                  { import: "Importar CSV", settings: "Ajustes" }[page] ||
                  "Vista general"}
              </strong>
            </span>
          </div>
          <div className="topbar-actions">
            <span className="today-label">
              {format(parseISO(now), "EEEE, d 'de' MMMM", { locale: es })}
            </span>
            <button
              className="icon-button"
              title={hidden ? "Mostrar importes" : "Ocultar importes"}
              aria-label={hidden ? "Mostrar importes" : "Ocultar importes"}
              onClick={() => setHidden(!hidden)}
            >
              {hidden ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
            <button
              className="icon-button"
              aria-label="Ayuda"
              onClick={() => setDialog({ type: "help" })}
            >
              <CircleHelp size={18} />
            </button>
            <span className="topbar-divider" />
            {user ? (
              <button
                className="login-button"
                onClick={() => void logout().catch((e) => notify(e.message))}
              >
                <LogOut size={16} />
                <span>Salir</span>
              </button>
            ) : (
              <button
                className="login-button"
                onClick={() => setDialog({ type: "login" })}
              >
                <LogIn size={16} />
                <span>Iniciar sesión</span>
              </button>
            )}
          </div>
        </header>
        <main>
          <div className={`demo-banner ${user ? "private-banner" : ""}`}>
            <span className="demo-icon">
              <ShieldCheck size={17} />
            </span>
            <p>
              {user ? (
                <>
                  <strong>Tu espacio privado.</strong>{" "}
                  {saving
                    ? "Guardando…"
                    : "Tus cambios se guardan en tu cuenta."}
                </>
              ) : (
                <>
                  <strong>Estás en modo explorador.</strong> Datos de ejemplo.
                  Tus cambios solo se guardan en esta sesión del navegador.
                </>
              )}
            </p>
            {!user && (
              <button onClick={() => setDialog({ type: "login" })}>
                Crear mi espacio <ArrowRight size={14} />
              </button>
            )}
          </div>
          <div className="page-heading">
            <div>
              <p className="eyebrow">
                {page === "overview"
                  ? "UNA MIRADA AL PRESENTE. UN PLAN PARA EL FUTURO."
                  : "TU DINERO, A TU MANERA."}
              </p>
              <h1 key={`t-${page}`} className="pagina">
                {(titles[page] || titles.overview)[0]}
              </h1>
              <p key={`d-${page}`} className="heading-description pagina">
                {(titles[page] || titles.overview)[1]}
              </p>
            </div>
            <div className="page-heading-actions">
              {["overview", "transactions", "analysis", "budgets"].includes(
                page,
              ) && monthSelector}
              <button
                className="button dark add-button"
                onClick={() => setDialog({ type: "transaction" })}
              >
                <Plus size={17} />
                <span>Añadir movimiento</span>
                <kbd>N</kbd>
              </button>
            </div>
          </div>
          {(page === "overview" || !titles[page]) && (
            <>
              <BankAlerts user={user} onChange={reload} onNavigate={go} />
              {state.transactions.some((t) => t.needsReview) && (
                <div className="info-strip bank-review-notice">
                  <Bell size={17} />
                  <p>
                    <strong>
                      {state.transactions.filter((t) => t.needsReview).length}{" "}
                      movimientos por revisar.
                    </strong>{" "}
                    Asigna categorías y crea reglas para las próximas
                    sincronizaciones.
                  </p>
                  <button className="text-button" onClick={() => go("review")}>
                    Revisar <ArrowRight size={14} />
                  </button>
                </div>
              )}
              <div className="stat-grid">
                <section className="wealth-card">
                  <div className="stat-label">
                    Patrimonio total <ArrowUpRight size={18} />
                  </div>
                  <div className="big-number">{formatted(total)}</div>
                  <div className="wealth-bottom">
                    <span>
                      <i />
                      Cuentas + inversiones
                    </span>
                    <svg
                      width="108"
                      height="36"
                      viewBox="0 0 108 36"
                      aria-hidden="true"
                    >
                      <path
                        d="M1 33 L16 27 L28 30 L42 18 L53 21 L70 8 L80 13 L106 1"
                        fill="none"
                        stroke="#cbdca8"
                        strokeWidth="1.8"
                      />
                    </svg>
                  </div>
                </section>
                <section className="stat-card">
                  <div className="stat-label">
                    Ingresos del periodo{" "}
                    <span className="stat-icon income">
                      <ArrowDownLeft size={17} />
                    </span>
                  </div>
                  <div className="stat-value">
                    {formatted(stats.current.income)}
                  </div>
                  <p>
                    <span className="positive">Entradas</span> hasta el día{" "}
                    {stats.elapsed}
                  </p>
                </section>
                <section className="stat-card">
                  <div className="stat-label">
                    Gastos del periodo{" "}
                    <span className="stat-icon expense">
                      <ArrowUpRight size={17} />
                    </span>
                  </div>
                  <div className="stat-value">
                    {formatted(stats.current.expense)}
                  </div>
                  <p>
                    <span
                      className={stats.delta <= 0 ? "positive" : "negative"}
                    >
                      {stats.percent !== null
                        ? `${stats.delta <= 0 ? "↘" : "↗"} ${Math.abs(stats.percent).toFixed(1)} %`
                        : "Sin comparativa"}
                    </span>{" "}
                    vs. periodo anterior
                  </p>
                </section>
                <section className="stat-card">
                  <div className="stat-label">
                    Ahorro del periodo{" "}
                    <span className="stat-icon saving">
                      <Leaf size={17} />
                    </span>
                  </div>
                  <div className="stat-value">
                    {formatted(stats.current.net)}
                  </div>
                  <p>
                    <span
                      className={
                        stats.current.net >= 0 ? "positive" : "negative"
                      }
                    >
                      {stats.current.income
                        ? `${Math.round((stats.current.net / stats.current.income) * 100)} % de tus ingresos`
                        : "Ingresos − gastos"}
                    </span>
                  </p>
                </section>
              </div>
              <div className="dashboard-mid">
                {chartPanel}
                {breakdown}
              </div>
              <div className="dashboard-bottom">
                <section className="panel">
                  <PanelTitle
                    label="TU DÍA A DÍA"
                    title="Últimos movimientos"
                    action="Ver todos"
                    onClick={() => go("transactions")}
                  />
                  {transactionRows(recent.slice(0, 5))}
                </section>
                <section className="panel account-summary">
                  <PanelTitle
                    label="CADA COSA EN SU LUGAR"
                    title="Tus cuentas"
                    action="Ver todas"
                    onClick={() => go("accounts")}
                  />
                  {balances.length ? (
                    balances.map((a) => (
                      <button
                        key={a.id}
                        className="account-row"
                        onClick={() => go("accounts")}
                      >
                        <span
                          className="bank-monogram"
                          style={{ background: a.color }}
                        >
                          {a.institution.slice(0, 2).toUpperCase()}
                        </span>
                        <span>
                          <strong>{a.institution}</strong>
                          <small>{a.name}</small>
                        </span>
                        <b>{formatted(a.balance)}</b>
                        <ChevronRight size={14} />
                      </button>
                    ))
                  ) : (
                    <Empty
                      title="Tu primera cuenta"
                      body="Empieza por el saldo que tienes hoy."
                      action="Añadir cuenta"
                      onClick={() => entity("account")}
                    />
                  )}
                  <div className="available">
                    <span>
                      Disponible tras próximos fijos <CircleHelp size={13} />
                    </span>
                    <strong>{formatted(cash - pending)}</strong>
                    <small>
                      Saldo actual menos {formatted(pending)} pendientes del
                      periodo.
                    </small>
                  </div>
                </section>
              </div>
              <div className="bottom-note">
                <span>
                  <span className="live-dot" /> A tu ritmo. Con perspectiva.
                </span>
                <span>
                  {user
                    ? "Tu información solo está disponible en tu cuenta."
                    : "Las cifras de la demo son ficticias."}
                </span>
              </div>
            </>
          )}
          {page === "transactions" && (
            <section className="panel">
              <div className="filter-bar">
                <label className="search">
                  <Search size={17} />
                  <input
                    placeholder="Buscar movimiento…"
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setLimit(25);
                    }}
                    aria-label="Buscar movimiento"
                  />
                </label>
                <select
                  aria-label="Tipo de movimiento"
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setLimit(25);
                  }}
                >
                  <option value="all">Todos los tipos</option>
                  <option value="expense">Gastos</option>
                  <option value="income">Ingresos</option>
                  <option value="transfer">Transferencias</option>
                </select>
                <select
                  aria-label="Filtrar por cuenta"
                  value={accountFilter}
                  onChange={(e) => {
                    setAccountFilter(e.target.value);
                    setLimit(25);
                  }}
                >
                  <option value="all">Todas las cuentas</option>
                  {state.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.institution} · {a.name}
                    </option>
                  ))}
                </select>
                <span className="muted">{filtered.length} movimientos</span>
              </div>
              {transactionRows(filtered.slice(0, limit))}
              {filtered.length > limit && (
                <button
                  className="button outline full"
                  onClick={() => setLimit((v) => v + 25)}
                >
                  Ver más movimientos
                </button>
              )}
              <p className="form-note">
                Pulsa un concepto para editarlo. Las transferencias mueven
                saldo, pero no cuentan como ingreso ni gasto.
              </p>
            </section>
          )}
          {page === "accounts" && (
            <>
              <div className="section-toolbar">
                <span className="muted">
                  {balances.length} cuentas · Saldo total{" "}
                  <b>{formatted(cash)}</b>
                </span>
                <button
                  className="button outline"
                  onClick={() => entity("account")}
                >
                  <Plus size={16} />
                  Añadir cuenta
                </button>
              </div>
              <div className="account-grid">
                {balances.map((a) => (
                  <section
                    className="bank-card"
                    key={a.id}
                    style={{ "--bank-color": a.color } as React.CSSProperties}
                  >
                    <div className="bank-card-top">
                      <span
                        className="bank-monogram"
                        style={{ background: a.color }}
                      >
                        {a.institution.slice(0, 2).toUpperCase()}
                      </span>
                      <span>{a.institution}</span>
                      <button
                        className="icon-button"
                        aria-label={`Editar ${a.name}`}
                        onClick={() => entity("account", a)}
                      >
                        <Pencil size={16} />
                      </button>
                    </div>
                    <p>{a.name}</p>
                    <h2>{formatted(a.balance)}</h2>
                    <div className="bank-card-bottom">
                      <span>
                        {a.type === "savings"
                          ? "Cuenta de ahorro"
                          : a.type === "cash"
                            ? "Efectivo"
                            : "Cuenta corriente"}
                      </span>
                      <CreditCard size={20} />
                    </div>
                    <button
                      className="text-button small"
                      onClick={() => {
                        if (
                          state.transactions.some(
                            (t) =>
                              t.accountId === a.id || t.toAccountId === a.id,
                          ) ||
                          state.rules.some((r) => r.accountId === a.id)
                        ) {
                          notify(
                            "Esta cuenta tiene movimientos o reglas. Consérvala para mantener tu historial.",
                          );
                          return;
                        }
                        confirm("¿Eliminar cuenta?", a.name, async () => {
                          if (
                            await update((s) => ({
                              ...s,
                              accounts: s.accounts.filter((v) => v.id !== a.id),
                            }))
                          )
                            setDialog(null);
                        });
                      }}
                    >
                      Eliminar cuenta vacía
                    </button>
                  </section>
                ))}
                <button className="add-card" onClick={() => entity("account")}>
                  <Plus size={26} strokeWidth={1} />
                  <span>Un lugar para tu dinero</span>
                  <small>Añadir otra cuenta</small>
                </button>
              </div>
              <div className="info-strip">
                <ShieldCheck size={19} />
                <p>
                  Registra el saldo inicial y añade tus movimientos. Puedes
                  importar un CSV o activar la lectura automática desde Bancos
                  conectados.
                </p>
              </div>
            </>
          )}
          {page === "investments" && (
            <>
              <div className="investment-hero">
                <div>
                  <p className="eyebrow">EL VALOR DE LA PACIENCIA</p>
                  <h2>{formatted(invested)}</h2>
                  <p>Valor de tu cartera · valoraciones manuales</p>
                </div>
                <div className="investment-gain">
                  <span>Rentabilidad no realizada</span>
                  <strong
                    className={invested >= cost ? "positive" : "negative"}
                  >
                    {invested >= cost ? "+" : ""}
                    {formatted(invested - cost)}
                  </strong>
                  <small>
                    {cost
                      ? `${(((invested - cost) / cost) * 100).toFixed(2)} % sobre ${formatted(cost)} aportados`
                      : "Añade tu primera posición"}
                  </small>
                </div>
                <button
                  className="button dark"
                  onClick={() => entity("holding")}
                >
                  <Plus size={17} />
                  Añadir inversión
                </button>
              </div>
              <section className="panel">
                <PanelTitle
                  title="Tu cartera"
                  label="DIVERSIFICAR ES DARTE OPCIONES"
                />
                {state.holdings.length ? (
                  <div className="holdings-list">
                    {state.holdings.map((h) => (
                      <div className="holding-row" key={h.id}>
                        <span className="ticker-icon">
                          {h.ticker.slice(0, 2)}
                        </span>
                        <div>
                          <strong>{h.name}</strong>
                          <small>
                            {h.ticker} · {h.kind}
                          </small>
                        </div>
                        <div className="holding-allocation">
                          <span>
                            {invested
                              ? Math.round((h.value / invested) * 100)
                              : 0}{" "}
                            %
                          </span>
                          <div className="progress">
                            <i
                              style={{
                                width: `${invested ? (h.value / invested) * 100 : 0}%`,
                              }}
                            />
                          </div>
                        </div>
                        <div className="holding-value">
                          <strong>{formatted(h.value)}</strong>
                          <small
                            className={
                              h.value >= h.cost ? "positive" : "negative"
                            }
                          >
                            {h.value >= h.cost ? "+" : ""}
                            {formatted(h.value - h.cost)}
                          </small>
                        </div>
                        <span className="valuation-date">
                          {format(parseISO(h.updated), "d MMM yy", {
                            locale: es,
                          })}
                        </span>
                        <button
                          className="icon-button"
                          aria-label={`Actualizar ${h.name}`}
                          onClick={() => entity("holding", h)}
                        >
                          <Pencil size={16} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`Eliminar ${h.name}`}
                          onClick={() =>
                            confirm(
                              "¿Eliminar posición?",
                              `${h.name}. No modifica ninguna cuenta bancaria.`,
                              async () => {
                                if (
                                  await update((s) => ({
                                    ...s,
                                    holdings: s.holdings.filter(
                                      (v) => v.id !== h.id,
                                    ),
                                  }))
                                )
                                  setDialog(null);
                              },
                            )
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <Empty
                    title="El futuro tiene su espacio."
                    body="Añade fondos, acciones, ETF o criptomonedas con el capital aportado y su valoración."
                    action="Añadir inversión"
                    onClick={() => entity("holding")}
                  />
                )}
              </section>
              <div className="info-strip">
                <CircleHelp size={19} />
                <p>
                  El patrimonio suma el saldo de tus cuentas y las valoraciones
                  de tu cartera. Registra las salidas hacia el bróker en tus
                  cuentas para evitar contar el capital dos veces. Los objetivos
                  de ahorro no se suman al patrimonio.
                </p>
              </div>
            </>
          )}
          {page === "budgets" && (
            <>
              <div className="section-toolbar">
                <h2>Un límite. Más libertad.</h2>
                <button
                  className="button outline"
                  onClick={() => entity("budget")}
                >
                  <Plus size={16} />
                  Definir presupuesto
                </button>
              </div>
              <div className="budget-grid">
                {state.budgets.map((b) => {
                  const used = spent.find(([c]) => c === b.category)?.[1] || 0,
                    ratio = used / b.limit;
                  return (
                    <section className="panel budget-card" key={b.category}>
                      <div>
                        <span
                          className="category-dot"
                          style={{ background: colorFor(b.category) }}
                        />
                        <h3>{b.category}</h3>
                        <button
                          className="icon-button"
                          aria-label={`Quitar presupuesto ${b.category}`}
                          onClick={() =>
                            confirm(
                              "¿Quitar presupuesto?",
                              `Los movimientos de ${b.category} se conservan.`,
                              async () => {
                                if (
                                  await update((s) => ({
                                    ...s,
                                    budgets: s.budgets.filter(
                                      (v) => v.category !== b.category,
                                    ),
                                  }))
                                )
                                  setDialog(null);
                              },
                            )
                          }
                        >
                          <X size={15} />
                        </button>
                      </div>
                      <p>
                        <strong>{formatted(used, false)}</strong>
                        <span> de {formatted(b.limit, false)}</span>
                      </p>
                      <div className={`progress ${ratio > 1 ? "over" : ""}`}>
                        <i
                          style={{ width: `${Math.min(100, ratio * 100)}%` }}
                        />
                      </div>
                      <div className="budget-bottom">
                        <span className={ratio > 1 ? "negative" : "muted"}>
                          {ratio > 1
                            ? `${formatted(used - b.limit, false)} por encima`
                            : `${formatted(b.limit - used, false)} disponibles`}
                        </span>
                        <button
                          className="text-button small"
                          onClick={() =>
                            setDialog({
                              type: "entity",
                              kind: "budget",
                              budget: b,
                            })
                          }
                        >
                          Ajustar
                        </button>
                      </div>
                    </section>
                  );
                })}
              </div>
              {!state.budgets.length && (
                <Empty
                  title="Decide qué es importante."
                  body="Define un límite por categoría para orientar tus decisiones del mes."
                  action="Crear presupuesto"
                  onClick={() => entity("budget")}
                />
              )}
              <div className="section-toolbar goals-heading">
                <div>
                  <p className="eyebrow">MOTIVOS PARA AHORRAR</p>
                  <h2>Algo que esperar.</h2>
                </div>
                <button
                  className="button outline"
                  onClick={() => entity("goal")}
                >
                  <Plus size={16} />
                  Nuevo objetivo
                </button>
              </div>
              <div className="goal-grid">
                {state.goals.map((g, i) => (
                  <section className="goal-card" key={g.id}>
                    <div className="goal-art">
                      <span>{i % 2 === 0 ? "◒" : "↗"}</span>
                      <small>EL FUTURO SE CONSTRUYE.</small>
                    </div>
                    <div className="goal-content">
                      <h3>{g.name}</h3>
                      <p>
                        {formatted(g.saved, false)}{" "}
                        <span>de {formatted(g.target, false)}</span>
                      </p>
                      <div className="progress">
                        <i
                          style={{
                            width: `${Math.min(100, (g.saved / g.target) * 100)}%`,
                          }}
                        />
                      </div>
                      <div>
                        <span>
                          {Math.round((g.saved / g.target) * 100)} % del camino
                        </span>
                        <button
                          className="text-button"
                          onClick={() => setDialog({ type: "goal", goal: g })}
                        >
                          Actualizar <ArrowUpRight size={15} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`Eliminar objetivo ${g.name}`}
                          onClick={() =>
                            confirm("¿Eliminar objetivo?", g.name, async () => {
                              if (
                                await update((s) => ({
                                  ...s,
                                  goals: s.goals.filter((v) => v.id !== g.id),
                                }))
                              )
                                setDialog(null);
                            })
                          }
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  </section>
                ))}
              </div>
            </>
          )}
          {page === "recurring" && (
            <>
              <div className="section-toolbar">
                <span className="muted">
                  {state.rules.filter((r) => r.active).length} reglas activas ·
                  Frecuencia mensual
                </span>
                <button
                  className="button outline"
                  disabled={!state.accounts.length}
                  onClick={() => entity("rule")}
                >
                  <Plus size={16} />
                  Añadir recurrente
                </button>
              </div>
              <section className="panel">
                {state.rules.length ? (
                  state.rules.map((r) => {
                    const next = occurrences(
                      r,
                      now,
                      iso(addMonths(parseISO(now), 3)),
                    ).filter(
                      (d) =>
                        !state.transactions.some(
                          (t) => t.recurringId === r.id && t.date === d,
                        ),
                    )[0];
                    return (
                      <div key={r.id} className="recurring-row">
                        <span className="transaction-icon">
                          <Repeat2 size={20} />
                        </span>
                        <div>
                          <strong>{r.name}</strong>
                          <small>
                            {r.category} · Día {r.day} de cada mes
                          </small>
                        </div>
                        <span className={`pill ${r.active ? "green" : ""}`}>
                          {r.active ? "Activo" : "Pausado"}
                        </span>
                        <span className="next-date">
                          {next
                            ? `Próximo: ${format(parseISO(next), "d MMM", { locale: es })}`
                            : "Sin próximo cargo"}
                        </span>
                        <b>
                          {r.type === "income" ? "+" : "−"}
                          {formatted(r.amount)}
                        </b>
                        <button
                          className="text-button"
                          onClick={() =>
                            void update((s) => ({
                              ...s,
                              rules: s.rules.map((v) =>
                                v.id === r.id
                                  ? {
                                      ...v,
                                      active: !v.active,
                                      startDate: !v.active ? now : v.startDate,
                                    }
                                  : v,
                              ),
                            }))
                          }
                        >
                          {r.active ? "Pausar" : "Activar"}
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`Editar ${r.name}`}
                          onClick={() => entity("rule", r)}
                        >
                          <Pencil size={15} />
                        </button>
                        <button
                          className="icon-button"
                          aria-label={`Eliminar recurrente ${r.name}`}
                          onClick={() =>
                            confirm(
                              "¿Eliminar regla?",
                              "Los movimientos ya generados se conservan.",
                              async () => {
                                if (
                                  await update((s) => ({
                                    ...s,
                                    rules: s.rules.filter((v) => v.id !== r.id),
                                  }))
                                )
                                  setDialog(null);
                              },
                            )
                          }
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    );
                  })
                ) : (
                  <Empty
                    title="No lo escribas dos veces."
                    body={
                      state.accounts.length
                        ? "Crea una regla para tu alquiler, nómina o suscripciones."
                        : "Añade primero una cuenta en la sección Cuentas."
                    }
                    action={
                      state.accounts.length ? "Añadir recurrente" : undefined
                    }
                    onClick={() => entity("rule")}
                  />
                )}
              </section>
              <div className="info-strip">
                <Repeat2 size={19} />
                <p>
                  Al abrir FinanX se generan los cargos pendientes hasta hoy,
                  una sola vez. Puedes editar después el importe real de cada
                  movimiento.
                </p>
              </div>
            </>
          )}
          {page === "analysis" && (
            <>
              <div className="analysis-summary">
                <p className="eyebrow">LO QUE DICEN TUS NÚMEROS</p>
                <h2>
                  {stats.previous.expense ? (
                    <>
                      Vas{" "}
                      <em>
                        {formatted(Math.abs(stats.delta))}{" "}
                        {stats.delta <= 0 ? "por debajo" : "por encima"}
                      </em>
                      <br />
                      del periodo anterior.
                    </>
                  ) : (
                    <>
                      Tu perspectiva empieza
                      <br />
                      <em>con el primer apunte.</em>
                    </>
                  )}
                </h2>
                <p>
                  Comparación al mismo número de días transcurridos. Las
                  transferencias quedan fuera.
                </p>
              </div>
              <div className="dashboard-mid">
                {chartPanel}
                {breakdown}
              </div>
              <div className="dashboard-bottom">
                <section className="panel">
                  <PanelTitle
                    title="Así crece tu ahorro"
                    label="LOS ÚLTIMOS SEIS PERIODOS"
                  />
                  <div className="main-chart">
                    {!hidden && (
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart
                          data={Array.from({ length: 6 }, (_, i) => {
                            const ref = iso(
                                addMonths(parseISO(reference), i - 5),
                              ),
                              p = periodFor(ref, state.settings.monthStart),
                              t = totals(
                                state.transactions,
                                p.start,
                                p.end > now ? now : p.end,
                              );
                            return {
                              name: format(parseISO(p.start), "MMM", {
                                locale: es,
                              }),
                              net: t.net / 100,
                            };
                          })}
                        >
                          <CartesianGrid vertical={false} stroke="#e9eae3" />
                          <XAxis
                            dataKey="name"
                            tickLine={false}
                            axisLine={false}
                            tick={{ fontSize: 12 }}
                          />
                          <YAxis
                            tickLine={false}
                            axisLine={false}
                            tick={{ fontSize: 11 }}
                            width={45}
                          />
                          <Tooltip
                            formatter={(v) => [
                              money(Number(v) * 100),
                              "Ahorro",
                            ]}
                          />
                          <Bar
                            dataKey="net"
                            fill="#58734e"
                            radius={[4, 4, 0, 0]}
                            maxBarSize={36}
                          />
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>
                </section>
                <section className="panel projection">
                  <PanelTitle
                    title="Mira un poco más allá"
                    label="UNA ESTIMACIÓN, NO UNA PROMESA"
                  />
                  {(() => {
                    const fixed = monthTransactions
                      .filter(
                        (t) =>
                          t.type === "expense" &&
                          t.date <= reference &&
                          (t.recurringId || t.category === "Vivienda"),
                      )
                      .reduce((n, t) => n + t.amount, 0);
                    const variable = stats.current.expense - fixed;
                    const projected =
                      fixed +
                      Math.round(
                        (variable / stats.elapsed) * stats.period.days,
                      ) +
                      pending;
                    return (
                      <>
                        <span className="muted">
                          Gasto estimado al cerrar el periodo
                        </span>
                        <h3>{formatted(projected)}</h3>
                        <p>
                          Gasto fijo registrado + ritmo diario del gasto
                          variable + próximos fijos.
                        </p>
                        <div className="projection-line">
                          <span>Fijos pendientes</span>
                          <b>{formatted(pending)}</b>
                        </div>
                        <div className="projection-line">
                          <span>Días restantes</span>
                          <b>{stats.remaining}</b>
                        </div>
                        <div className="projection-line">
                          <span>Margen diario según ingresos cobrados</span>
                          <b>
                            {formatted(
                              stats.remaining
                                ? Math.max(
                                    0,
                                    Math.floor(
                                      (stats.current.net - pending) /
                                        stats.remaining,
                                    ),
                                  )
                                : 0,
                            )}
                          </b>
                        </div>
                      </>
                    );
                  })()}
                </section>
              </div>
            </>
          )}
          {page === "banks" && (
            <BankingView
              state={state}
              user={user}
              onLogin={() => setDialog({ type: "login" })}
              onChange={reload}
              notify={notify}
            />
          )}
          {page === "review" && (
            <ReviewView
              state={state}
              user={user}
              update={update}
              onChange={reload}
              notify={notify}
            />
          )}
          {page === "import" && (
            <ImportView state={state} update={update} notify={notify} />
          )}
          {page === "settings" && (
            <div className="settings-layout">
              <section className="panel">
                <PanelTitle
                  title="Tu forma de organizarte"
                  label="PREFERENCIAS"
                />
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    if (
                      await update((s) => ({
                        ...s,
                        settings: {
                          name: String(f.get("name")).trim(),
                          monthStart: Number(f.get("day")),
                        },
                      }))
                    )
                      notify("Preferencias guardadas");
                  }}
                >
                  <Field label="Nombre de tu espacio">
                    <input
                      name="name"
                      defaultValue={state.settings.name}
                      required
                      maxLength={120}
                    />
                  </Field>
                  <Field label="Mi mes empieza el día">
                    <select name="day" defaultValue={state.settings.monthStart}>
                      {Array.from({ length: 28 }, (_, i) => (
                        <option key={i} value={i + 1}>
                          {i + 1}
                          {i === 0 ? " · Mes natural" : ""}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <p className="form-note">
                    Si cobras el 25, tu periodo puede ir del 25 al 24. Todos los
                    cálculos usan EUR y la fecha de Madrid.
                  </p>
                  <button className="button dark">
                    Guardar preferencias
                    <Check size={16} />
                  </button>
                </form>
              </section>
              <section className="panel">
                <PanelTitle
                  title="Tus datos son tuyos"
                  label="CONTROL Y PRIVACIDAD"
                />
                <p className="muted">
                  {user
                    ? "Tu información se guarda en tu cuenta privada."
                    : "La demo usa sessionStorage. Los cambios sobreviven a recargas y se eliminan al terminar la sesión de la pestaña, salvo que el navegador la restaure. Una pestaña duplicada puede heredar una copia inicial."}
                </p>
                <div className="settings-actions">
                  <button
                    className="button outline"
                    onClick={() =>
                      download(
                        `finanx-${now}.json`,
                        JSON.stringify(state, null, 2),
                      )
                    }
                  >
                    <Download size={16} />
                    Exportar copia completa (JSON)
                  </button>
                  <button
                    className="button outline"
                    onClick={() => {
                      const quote = (v: string) =>
                        '"' +
                        (/^[=+@\t\r]/.test(v) ||
                        (v.startsWith("-") && !/^-\d+(,\d{2})?$/.test(v))
                          ? "'"
                          : "") +
                        v.replace(/"/g, '""') +
                        '"';
                      const rows = state.transactions.map((t) =>
                        [
                          t.date,
                          (((t.type === "expense" ? -1 : 1) * t.amount) / 100)
                            .toFixed(2)
                            .replace(".", ","),
                          t.description,
                          t.category,
                          state.accounts.find((a) => a.id === t.accountId)
                            ?.name || "",
                          t.type,
                          state.accounts.find((a) => a.id === t.toAccountId)
                            ?.name || "",
                        ]
                          .map(quote)
                          .join(";"),
                      );
                      download(
                        `finanx-movimientos-${now}.csv`,
                        "\uFEFFfecha;importe;descripcion;categoria;cuenta;tipo;destino\n" +
                          rows.join("\n"),
                        "text/csv;charset=utf-8",
                      );
                    }}
                  >
                    <Download size={16} />
                    Exportar movimientos (CSV)
                  </button>
                  <label className="button outline">
                    <Upload size={16} />
                    Restaurar copia JSON
                    <input
                      hidden
                      type="file"
                      accept=".json"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        try {
                          if (file.size > 4e6)
                            throw Error("La copia supera los 4 MB");
                          const restored = stateSchema.parse(
                            JSON.parse(await file.text()),
                          );
                          confirm(
                            "¿Restaurar esta copia?",
                            `Sustituirá tus datos por ${restored.accounts.length} cuentas y ${restored.transactions.length} movimientos.`,
                            async () => {
                              if (await update(() => restored)) {
                                setDialog(null);
                                notify("Copia restaurada");
                              }
                            },
                          );
                        } catch {
                          notify(
                            "La copia no tiene un formato válido de FinanX.",
                          );
                        }
                      }}
                    />
                  </label>
                  {!user && (
                    <button
                      className="button outline"
                      onClick={() =>
                        confirm(
                          "¿Reiniciar la demo?",
                          "Se borrarán los cambios de esta sesión y volverán los datos de ejemplo.",
                          async () => {
                            if (await update(() => materialize(demoState()))) {
                              setDialog(null);
                              notify("Demo reiniciada");
                            }
                          },
                        )
                      }
                    >
                      <Repeat2 size={16} />
                      Volver a los datos de ejemplo
                    </button>
                  )}
                  <button
                    className="text-button danger"
                    onClick={() =>
                      confirm(
                        "¿Empezar de cero?",
                        "Se eliminarán las cuentas, movimientos, reglas, inversiones y objetivos de este espacio. Exporta antes una copia si quieres conservarlos.",
                        async () => {
                          if (await update(() => emptyState())) {
                            setDialog(null);
                            notify("Espacio vacío, listo para empezar");
                          }
                        },
                      )
                    }
                  >
                    <Trash2 size={15} />
                    Vaciar este espacio
                  </button>
                </div>
              </section>
            </div>
          )}
          <footer>
            <span className="footer-brand">FinanX</span>
            <span>Tu dinero, con perspectiva.</span>
            <span>
              Diseñado por{" "}
              <a
                href="https://www.pedrogomez.dev"
                target="_blank"
                rel="noreferrer"
              >
                Pedro Gómez ↗
              </a>, © 2027
            </span>
          </footer>
        </main>
      </div>
      {dialog?.type === "transaction" && (
        <TransactionForm
          state={state}
          update={update}
          initial={dialog.initial}
          onClose={() => setDialog(null)}
          onAccount={() => entity("account")}
        />
      )}
      {dialog?.type === "entity" && (
        <EntityForm
          kind={dialog.kind}
          state={state}
          update={update}
          initial={dialog.initial}
          initialBudget={dialog.budget}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "login" && (
        <LoginForm
          login={async (...args) => {
            await login(...args);
            notify("Bienvenido a tu espacio privado");
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "goal" && (
        <GoalContribution
          goal={dialog.goal}
          update={update}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "confirm" && (
        <Modal
          title={dialog.title}
          subtitle={dialog.body}
          onClose={() => setDialog(null)}
        >
          <div className="confirm-actions">
            <button className="button outline" onClick={() => setDialog(null)}>
              Cancelar
            </button>
            <button
              className="button dark"
              disabled={saving}
              onClick={() => void dialog.action()}
            >
              {saving ? "Guardando…" : "Confirmar"}
            </button>
          </div>
        </Modal>
      )}
      {dialog?.type === "help" && (
        <Modal title="Un poco más de claridad." onClose={() => setDialog(null)}>
          <div className="help-content">
            <p>
              <b>Empieza por tus cuentas.</b> Añade el saldo inicial o explora
              los datos de ejemplo.
            </p>
            <p>
              <b>Un apunte rápido.</b> Pulsa N, escribe un importe, elige
              categoría y pulsa Enter.
            </p>
            <p>
              <b>Importa tu historial.</b> Sube un CSV, conecta columnas y
              revisa la vista previa. Los duplicados se omiten.
            </p>
            <p>
              <b>Un espacio solo tuyo.</b> Crea una cuenta para guardar datos
              privados. La demo nunca se mezcla con ellos.
            </p>
            <p>
              <b>Tu cartera, a tu ritmo.</b> Las inversiones usan valoraciones
              manuales, no precios en directo.
            </p>
          </div>
        </Modal>
      )}
      {/* Siempre montado: así el aviso también se ve salir, con el último texto. */}
      <div className={toast ? "toast is-open" : "toast"} role="status">
        <Check size={17} />
        <span>{toast || lastToast.current}</span>
        <button aria-label="Cerrar aviso" onClick={() => setToast("")}>
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
