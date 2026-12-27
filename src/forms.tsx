import { useState, type FormEvent } from "react";
import { ArrowRight, Check, LockKeyhole, ShieldCheck } from "lucide-react";
import { Field, Modal } from "./components";
import {
  categories,
  availableCategories,
  money,
  parseMoney,
  today,
  type FinanceState,
  type Transaction,
  type Account,
  type Holding,
  type RecurringRule,
} from "./lib/domain";
type Update = (fn: (s: FinanceState) => FinanceState) => Promise<boolean>;
export function TransactionForm({
  state,
  update,
  onClose,
  initial,
  onAccount,
}: {
  state: FinanceState;
  update: Update;
  onClose: () => void;
  initial?: Transaction;
  onAccount: () => void;
}) {
  const [type, setType] = useState<Transaction["type"]>(
      initial?.type || "expense",
    ),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [category, setCategory] = useState(initial?.category || "Otros");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      const amount = parseMoney(String(f.get("amount")));
      if (amount <= 0) throw Error("El importe debe ser mayor que cero");
      const tx: Transaction = {
        ...initial,
        id: initial?.id || crypto.randomUUID(),
        type,
        amount,
        description: String(f.get("description") || ""),
        category: type === "transfer" ? "Transferencia" : category,
        date: String(f.get("date")),
        accountId: String(f.get("account")),
        toAccountId:
          type === "transfer" ? String(f.get("destination")) : undefined,
      };
      if (type === "transfer" && tx.accountId === tx.toAccountId)
        throw Error("Elige una cuenta de destino diferente");
      setBusy(true);
      if (
        await update((s) => ({
          ...s,
          transactions: initial
            ? s.transactions.map((t) => (t.id === initial.id ? tx : t))
            : [...s.transactions, tx],
        }))
      )
        onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={initial ? "Editar movimiento" : "Un pequeño apunte."}
      subtitle="Y sigue con tu día."
      onClose={onClose}
    >
      {!state.accounts.length ? (
        <div className="empty">
          <p>
            Primero necesitas una cuenta para saber dónde se mueve tu dinero.
          </p>
          <button className="button dark" onClick={onAccount}>
            Crear mi primera cuenta
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <div className="segmented" data-barra="tipo">
            {(["expense", "income", "transfer"] as const).map((t, i) => (
              <button
                key={t}
                type="button"
                className={type === t ? "selected" : ""}
                aria-pressed={type === t}
                onClick={() => setType(t)}
              >
                {["Gasto", "Ingreso", "Transferencia"][i]}
              </button>
            ))}
          </div>
          <label className="amount-field">
            <span>Importe</span>
            <div>
              <input
                name="amount"
                aria-label="Importe"
                inputMode="decimal"
                placeholder="0,00"
                autoFocus
                required
                defaultValue={
                  initial
                    ? (initial.amount / 100).toFixed(2).replace(".", ",")
                    : ""
                }
              />
              <span>€</span>
            </div>
          </label>
          {type !== "transfer" && (
            <div className="chips">
              {availableCategories(state)
                .filter((c) =>
                  type === "income"
                    ? ["Nómina", "Freelance", "Otros"].includes(c) ||
                      !categories.includes(c)
                    : !["Nómina", "Freelance"].includes(c),
                )
                .map((c) => (
                  <button
                    type="button"
                    key={c}
                    onClick={() => setCategory(c)}
                    className={category === c ? "selected" : ""}
                  >
                    {c}
                  </button>
                ))}
            </div>
          )}
          <div className="form-grid">
            <Field label="Cuenta">
              <select
                name="account"
                defaultValue={
                  initial?.accountId ||
                  state.transactions.at(-1)?.accountId ||
                  state.accounts[0].id
                }
              >
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.institution} · {a.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Fecha">
              <input
                name="date"
                type="date"
                required
                defaultValue={initial?.date || today()}
              />
            </Field>
          </div>
          {type === "transfer" && (
            <Field label="Cuenta de destino">
              <select
                name="destination"
                defaultValue={initial?.toAccountId || state.accounts[1]?.id}
              >
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.institution} · {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Concepto · opcional">
            <input
              name="description"
              maxLength={200}
              placeholder="¿En qué lo has disfrutado?"
              defaultValue={initial?.description}
            />
          </Field>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="button dark full" disabled={busy}>
            {busy
              ? "Guardando…"
              : initial
                ? "Guardar cambios"
                : "Guardar movimiento"}
            <ArrowRight size={17} />
          </button>
          <p className="form-note">Enter para guardar · Escape para cerrar</p>
        </form>
      )}
    </Modal>
  );
}
export function EntityForm({
  kind,
  state,
  update,
  onClose,
  initial,
  initialBudget,
}: {
  kind: "account" | "holding" | "rule" | "budget" | "goal";
  state: FinanceState;
  update: Update;
  onClose: () => void;
  initial?: Account | Holding | RecurringRule;
  initialBudget?: FinanceState["budgets"][number];
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const value = (key: string) =>
    initial
      ? (initial as unknown as Record<string, string | number>)[key]
      : undefined;
  const amount = (key: string) =>
    value(key) !== undefined
      ? (Number(value(key)) / 100).toFixed(2)
      : undefined;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    try {
      const f = new FormData(e.currentTarget),
        text = (key: string) => String(f.get(key) || "").trim(),
        cash = (key: string) => parseMoney(text(key));
      const id = initial?.id || crypto.randomUUID();
      setBusy(true);
      let success = false;
      if (kind === "account") {
        const a: Account = {
          id,
          name: text("name"),
          institution: text("institution"),
          type: text("type") as Account["type"],
          opening: cash("opening"),
          openingDate: text("date"),
          color: text("color"),
        };
        success = await update((s) => ({
          ...s,
          accounts: initial
            ? s.accounts.map((v) => (v.id === id ? a : v))
            : [...s.accounts, a],
        }));
      }
      if (kind === "holding") {
        const h: Holding = {
          id,
          name: text("name"),
          ticker: text("ticker"),
          kind: text("kind") as Holding["kind"],
          cost: cash("cost"),
          value: cash("value"),
          updated: text("date"),
        };
        success = await update((s) => ({
          ...s,
          holdings: initial
            ? s.holdings.map((v) => (v.id === id ? h : v))
            : [...s.holdings, h],
        }));
      }
      if (kind === "rule") {
        const r: RecurringRule = {
          id,
          name: text("name"),
          accountId: text("account"),
          category: text("category"),
          amount: cash("amount"),
          type: text("type") as RecurringRule["type"],
          day: Number(text("day")),
          startDate: text("date"),
          active: true,
        };
        success = await update((s) => ({
          ...s,
          rules: initial
            ? s.rules.map((v) => (v.id === id ? r : v))
            : [...s.rules, r],
        }));
      }
      if (kind === "budget") {
        const b = { category: text("category"), limit: cash("amount") };
        success = await update((s) => ({
          ...s,
          budgets: [
            ...s.budgets.filter(
              (v) =>
                v.category !== b.category &&
                v.category !== initialBudget?.category,
            ),
            b,
          ],
        }));
      }
      if (kind === "goal") {
        const g = {
          id,
          name: text("name"),
          target: cash("target"),
          saved: cash("saved"),
        };
        success = await update((s) => ({ ...s, goals: [...s.goals, g] }));
      }
      if (success) onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        (initial || initialBudget ? "Editar " : "Añadir ") +
        {
          account: "cuenta",
          holding: "inversión",
          rule: "recurrente",
          budget: "presupuesto",
          goal: "objetivo",
        }[kind]
      }
      subtitle={
        kind === "holding"
          ? "Valoración manual. No se consultan cotizaciones en tiempo real."
          : undefined
      }
      onClose={onClose}
    >
      <form onSubmit={submit}>
        {kind !== "budget" && (
          <Field label="Nombre">
            <input
              name="name"
              required
              maxLength={120}
              autoFocus
              defaultValue={value("name")}
              placeholder={
                {
                  account: "Mi cuenta principal",
                  holding: "Vanguard FTSE All-World",
                  rule: "Alquiler",
                  goal: "Un viaje que recordar",
                  budget: "",
                }[kind]
              }
            />
          </Field>
        )}
        {kind === "account" && (
          <>
            <Field label="Banco o entidad">
              <input
                name="institution"
                required
                maxLength={120}
                defaultValue={value("institution")}
                placeholder="BBVA, Revolut, efectivo…"
              />
            </Field>
            <div className="form-grid">
              <Field label="Tipo">
                <select name="type" defaultValue={value("type")}>
                  <option value="checking">Cuenta corriente</option>
                  <option value="savings">Ahorro</option>
                  <option value="cash">Efectivo</option>
                </select>
              </Field>
              <Field label="Saldo inicial (€)">
                <input
                  name="opening"
                  inputMode="decimal"
                  defaultValue={amount("opening") || "0"}
                  required
                />
              </Field>
            </div>
            <div className="form-grid">
              <Field label="Fecha del saldo inicial">
                <input
                  name="date"
                  type="date"
                  defaultValue={value("openingDate") || today()}
                  required
                />
              </Field>
              <Field label="Color">
                <input
                  name="color"
                  type="color"
                  defaultValue={value("color") || "#263e4f"}
                />
              </Field>
            </div>
          </>
        )}
        {kind === "holding" && (
          <>
            <div className="form-grid">
              <Field label="Símbolo">
                <input
                  name="ticker"
                  required
                  maxLength={120}
                  defaultValue={value("ticker")}
                  placeholder="VWCE"
                />
              </Field>
              <Field label="Clase de activo">
                <select name="kind" defaultValue={value("kind")}>
                  {["ETF", "Acciones", "Cripto", "Fondo"].map((k) => (
                    <option key={k}>{k}</option>
                  ))}
                </select>
              </Field>
              <Field label="Capital aportado (€)">
                <input
                  name="cost"
                  required
                  inputMode="decimal"
                  defaultValue={amount("cost")}
                />
              </Field>
              <Field label="Valor actual (€)">
                <input
                  name="value"
                  required
                  inputMode="decimal"
                  defaultValue={amount("value")}
                />
              </Field>
            </div>
            <Field label="Fecha de valoración">
              <input
                name="date"
                type="date"
                required
                defaultValue={value("updated") || today()}
                max={today()}
              />
            </Field>
            <p className="form-note">
              Registra aquí el valor total de la posición. Las aportaciones no
              descuentan saldo bancario automáticamente.
            </p>
          </>
        )}
        {(kind === "rule" || kind === "budget") && (
          <>
            <Field label="Categoría">
              <select
                name="category"
                defaultValue={value("category") || initialBudget?.category}
              >
                {availableCategories(state).map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </Field>
            <Field
              label={kind === "budget" ? "Límite mensual (€)" : "Importe (€)"}
            >
              <input
                name="amount"
                required
                inputMode="decimal"
                defaultValue={
                  amount("amount") ||
                  (initialBudget
                    ? (initialBudget.limit / 100).toFixed(2)
                    : undefined)
                }
              />
            </Field>
          </>
        )}
        {kind === "rule" && (
          <>
            <div className="form-grid">
              <Field label="Cuenta">
                <select
                  name="account"
                  defaultValue={value("accountId")}
                  required
                >
                  {state.accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.institution} · {a.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Tipo">
                <select name="type" defaultValue={value("type")}>
                  <option value="expense">Gasto</option>
                  <option value="income">Ingreso</option>
                </select>
              </Field>
              <Field label="Día de cada mes">
                <input
                  name="day"
                  type="number"
                  min="1"
                  max="31"
                  defaultValue={value("day") || 1}
                  required
                />
              </Field>
              <Field label="A partir del">
                <input
                  name="date"
                  type="date"
                  min={initial ? undefined : today()}
                  defaultValue={value("startDate") || today()}
                  required
                />
              </Field>
            </div>
            <p className="form-note">
              Se genera al abrir la app. Si el mes es más corto, se usa su
              último día.
            </p>
          </>
        )}
        {kind === "goal" && (
          <div className="form-grid">
            <Field label="Objetivo (€)">
              <input name="target" inputMode="decimal" required />
            </Field>
            <Field label="Ya reservado (€)">
              <input
                name="saved"
                inputMode="decimal"
                defaultValue="0"
                required
              />
            </Field>
          </div>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        <button className="button dark full" disabled={busy}>
          {busy ? "Guardando…" : "Guardar"}
          <Check size={17} />
        </button>
      </form>
    </Modal>
  );
}
export function LoginForm({
  login,
  onClose,
}: {
  login: (email: string, password: string, register: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [register, setRegister] = useState(false),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await login(String(f.get("email")), String(f.get("password")), register);
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={register ? "Tu dinero. Tu espacio." : "Qué bien verte de nuevo."}
      subtitle="Tus finanzas privadas, separadas de la demo."
      onClose={onClose}
    >
      <div className="auth-symbol">
        <LockKeyhole size={26} />
      </div>
      <form onSubmit={submit}>
        <Field label="Correo electrónico">
          <input
            name="email"
            type="email"
            autoComplete="username"
            required
            autoFocus
            maxLength={254}
          />
        </Field>
        <Field label="Contraseña">
          <input
            name="password"
            type="password"
            autoComplete={register ? "new-password" : "current-password"}
            minLength={register ? 12 : 1}
            maxLength={128}
            required
            placeholder={register ? "Al menos 12 caracteres" : ""}
          />
        </Field>
        {register && (
          <p className="form-note">
            Guarda tu contraseña en un gestor. La recuperación por correo
            todavía no está disponible.
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="button dark full" disabled={busy}>
          {busy
            ? "Conectando…"
            : register
              ? "Crear cuenta privada"
              : "Iniciar sesión"}
          <ArrowRight size={17} />
        </button>
      </form>
      <button
        className="text-button auth-switch"
        onClick={() => {
          setRegister(!register);
          setError("");
        }}
      >
        {register ? "Ya tengo una cuenta" : "Crear mi cuenta privada"}
      </button>
      <p className="privacy-note">
        <ShieldCheck size={16} /> La demo no se importa a tu cuenta. Empiezas
        con un espacio vacío.
      </p>
    </Modal>
  );
}
export function GoalContribution({
  goal,
  update,
  onClose,
}: {
  goal: FinanceState["goals"][number];
  update: Update;
  onClose: () => void;
}) {
  const [error, setError] = useState("");
  return (
    <Modal
      title={goal.name}
      subtitle={`Tienes ${money(goal.saved)} de ${money(goal.target)} reservados.`}
      onClose={onClose}
    >
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const saved = parseMoney(
              String(new FormData(e.currentTarget).get("saved")),
            );
            if (saved < 0) throw Error("El ahorro no puede ser negativo");
            if (
              await update((s) => ({
                ...s,
                goals: s.goals.map((g) =>
                  g.id === goal.id ? { ...g, saved } : g,
                ),
              }))
            )
              onClose();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      >
        <Field label="Total reservado para este objetivo (€)">
          <input
            autoFocus
            name="saved"
            required
            inputMode="decimal"
            defaultValue={(goal.saved / 100).toFixed(2)}
          />
        </Field>
        <p className="form-note">
          Es una asignación de tu ahorro, no un movimiento bancario. No se suma
          al patrimonio.
        </p>
        {error && <p className="error">{error}</p>}
        <button className="button dark full">Actualizar objetivo</button>
      </form>
    </Modal>
  );
}
