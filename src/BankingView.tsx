import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Check,
  CircleAlert,
  Landmark,
  Link2,
  RefreshCw,
  Search,
  ShieldCheck,
  Unplug,
  X,
  Pencil,
} from "lucide-react";
import { api } from "./lib/store";
import {
  availableCategories,
  rememberCategory,
  resolveCategory,
  money,
  parseMoney,
  today,
  type FinanceState,
} from "./lib/domain";
import {
  applyEditedCategoryRule,
  normalize,
  syncWindow,
  type CategorizationRule,
} from "./lib/banking";
import { Empty, Field, Modal, PanelTitle } from "./components";
type BankAccount = {
  id: string;
  accountId: string | null;
  name: string;
  iban: string | null;
  currency: string;
  enabled: boolean;
  available: boolean;
  initializing: boolean;
};
type Connection = {
  id: string;
  name: string;
  country: string;
  status: string;
  expires: string;
  lastSync: string | null;
  error: string | null;
  revocationPending: boolean;
  accounts: BankAccount[];
};
type Status = {
  configured: boolean;
  allowed: boolean;
  environment: string | null;
  userId: string;
};
const statuses: Record<string, string> = {
  active: "Conectado",
  expiring: "Próximo a caducar",
  expired: "Necesita renovación",
  revoked: "Desconectado",
  error: "Revisar conexión",
};
const dates = (v: string) =>
  new Intl.DateTimeFormat("es-ES", {
    dateStyle: "medium",
    timeZone: "Europe/Madrid",
  }).format(new Date(v));
export function BankAlerts({
  user,
  onChange,
  onNavigate,
}: {
  user: string | null;
  onChange: () => Promise<void>;
  onNavigate: (p: string) => void;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  useEffect(() => {
    let cancelled = false;
    if (!user) {
      setConnections([]);
      return;
    }
    async function check() {
      try {
        const status: Status = await api("/bank/status");
        const data = await api("/bank/connections");
        if (!cancelled) setConnections(data.connections);
        if (!status.configured || !status.allowed || cancelled) return;
        for (const c of data.connections as Connection[]) {
          if (cancelled) return;
          if (
            ["active", "expiring", "error"].includes(c.status) &&
            c.accounts.some((a) => a.enabled) &&
            (!c.lastSync || Date.now() - Date.parse(c.lastSync) > 3600000)
          ) {
            try {
              await api(`/bank/connections/${c.id}/sync`, {
                method: "POST",
                body: JSON.stringify({ automatic: true }),
              });
              // The shared store must refresh even when navigation unmounts this panel.
              // reload() rejects responses from a previous login session.
              await onChange();
            } catch {
              /* Connection errors are persisted and displayed below. */
            }
          }
        }
        if (!cancelled) {
          const fresh = await api("/bank/connections");
          setConnections(fresh.connections);
        }
      } catch {
        /* The manual view exposes service errors and retry. */
      }
    }
    void check();
    return () => {
      cancelled = true;
    };
  }, [user, onChange]);
  const alerts = connections.filter((c) =>
    ["expiring", "expired", "error"].includes(c.status),
  );
  if (!alerts.length) return null;
  return (
    <div className="bank-alerts">
      {alerts.map((c) => (
        <div className="info-strip" key={c.id}>
          <CircleAlert size={17} />
          <p>
            <strong>{c.name}.</strong>{" "}
            {c.status === "expiring"
              ? `El consentimiento caduca el ${dates(c.expires)}.`
              : c.status === "expired"
                ? "Renueva el consentimiento para volver a sincronizar."
                : c.error || "Revisa la conexión."}{" "}
            Tus movimientos se conservan.
          </p>
          <button className="text-button" onClick={() => onNavigate("banks")}>
            Revisar <ArrowRight size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
export default function BankingView({
  state,
  user,
  onLogin,
  onChange,
  notify,
}: {
  state: FinanceState;
  user: string | null;
  onLogin: () => void;
  onChange: () => Promise<void>;
  notify: (v: string) => void;
}) {
  const [status, setStatus] = useState<Status | null>(null),
    [connections, setConnections] = useState<Connection[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [banks, setBanks] = useState<
      { name: string; country: string; psu_types: string[] }[] | null
    >(null),
    [search, setSearch] = useState(""),
    [mapping, setMapping] = useState<BankAccount | null>(null),
    [disconnect, setDisconnect] = useState<Connection | null>(null),
    [automatic, setAutomatic] = useState(true),
    [choice, setChoice] = useState("new");
  const refresh = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const [s, c] = await Promise.all([
        api("/bank/status"),
        api("/bank/connections"),
        onChange(),
      ]);
      setStatus(s);
      setConnections(c.connections);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [user, onChange]);
  useEffect(() => {
    void refresh();
    const code = new URLSearchParams(location.search).get("bank_error");
    if (code) {
      const messages: Record<string, string> = {
        cancelled:
          "Has cancelado la autorización. No se ha conectado ninguna cuenta.",
        expired: "La autorización caducó. Inicia la conexión otra vez.",
        no_accounts:
          "El proveedor no devolvió cuentas EUR. Comprueba que hayas vinculado tus cuentas en Enable Banking.",
        invalid: "La autorización recibida no es válida.",
        response_format: "FinanX no pudo interpretar la respuesta de Enable Banking tras la autorización. No es un error de tu clave bancaria. Referencia: RESPONSE_FORMAT.",
        provider_session: "Enable Banking no pudo entregar la sesión autorizada a FinanX. Referencia: PROVIDER_SESSION.",
        storage: "No se pudo guardar la conexión autorizada en FinanX. Referencia: CONNECTION_STORAGE.",
        failed:
          "No se pudo finalizar la conexión en FinanX después de volver del banco. Tus datos guardados se conservan. Referencia: CALLBACK_FAILED.",
      };
      setError(messages[code] || messages.failed);
      history.replaceState(null, "", location.pathname + location.hash);
    }
  }, [refresh]);
  async function action(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function authorize(
    name: string,
    country: string,
    connectionId?: string,
  ) {
    await action(async () => {
      const result = await api("/bank/authorize", {
        method: "POST",
        body: JSON.stringify({ name, country, connectionId }),
      });
      location.assign(result.url);
    });
  }
  async function sync(c: Connection) {
    await action(async () => {
      const result = await api(`/bank/connections/${c.id}/sync`, {
        method: "POST",
        body: "{}",
      });
      if (result.skipped) notify(result.message);
      else {
        notify(
          `${result.imported} nuevos · ${result.duplicatesSkipped} duplicados omitidos · ${result.pendingSkipped} pendientes omitidos`,
        );
      }
      await refresh();
    });
  }
  async function map(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await action(async () => {
      const payload =
        choice === "new"
          ? {
              linkId: mapping!.id,
              create: {
                name: String(f.get("name")),
                automatic,
                opening: automatic ? 0 : parseMoney(String(f.get("opening"))),
                openingDate: String(
                  f.get("date") || syncWindow(null, today()).from,
                ),
              },
            }
          : {
              linkId: mapping!.id,
              accountId: choice === "none" ? null : choice,
            };
      await api("/bank/map", { method: "POST", body: JSON.stringify(payload) });
      await onChange();
      setMapping(null);
      await refresh();
      notify("Asociación guardada. Ya puedes sincronizar el banco.");
    });
  }
  if (!user)
    return (
      <section className="panel">
        <Empty
          title="Tu banco, en tu espacio privado."
          body="La demo no conecta bancos. Inicia sesión para consultar la conexión personal de solo lectura; nunca te pediremos las claves de tu banco."
          action="Iniciar sesión"
          onClick={onLogin}
        />
        <div className="info-strip">
          <ShieldCheck size={19} />
          <p>
            Enable Banking gestiona el consentimiento. Los reclutadores pueden
            seguir explorando la demo sin acceder a tus cuentas reales.
          </p>
        </div>
      </section>
    );
  return (
    <>
      <section className="bank-intro panel">
        <Landmark size={28} strokeWidth={1.3} />
        <div>
          <p className="eyebrow">SOLO LECTURA. SIEMPRE BAJO TU CONTROL.</p>
          <h2>Menos apuntes. Más perspectiva.</h2>
          <p>
            Conecta tus cuentas personales mediante Enable Banking. Sin pagos,
            sin guardar claves bancarias. El CSV sigue disponible para tu
            historial anterior.
          </p>
        </div>
        <span className="pill green">
          {status?.environment === "PRODUCTION"
            ? "Producción restringida"
            : status?.environment === "SANDBOX"
              ? "Sandbox"
              : "Pendiente de activar"}
        </span>
      </section>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {loading && !status && <p className="muted">Consultando conexiones…</p>}
      {status && (!status.configured || !status.allowed) && (
        <section className="panel bank-setup">
          <h2>
            {!status.configured
              ? "La integración está preparada."
              : "Acceso bancario restringido."}
          </h2>
          <p className="muted">
            {!status.configured
              ? "Falta registrar la aplicación en Enable Banking y configurar sus claves en el servidor. Hasta entonces no se envía información al proveedor."
              : "Solo los usuarios autorizados por el titular pueden vincular cuentas. La conexión bancaria no está habilitada para cuentas públicas."}
          </p>
          <details>
            <summary>Datos para activar mi acceso personal</summary>
            <p>Identificador de tu usuario de FinanX:</p>
            <code>{status.userId}</code>
            <p>
              Comparte solo este identificador con el administrador. Nunca
              pegues aquí claves privadas ni contraseñas bancarias.
            </p>
          </details>
          <a
            className="text-button"
            href="https://enablebanking.com/sign-in/"
            target="_blank"
            rel="noreferrer"
          >
            Abrir Enable Banking <ArrowRight size={15} />
          </a>
        </section>
      )}
      <div className="section-toolbar">
        <h2>Tus conexiones</h2>
        <div className="bank-actions">
          <button
            className="button outline"
            onClick={() => void refresh()}
            disabled={busy}
          >
            <RefreshCw size={15} />
            Actualizar
          </button>
          <button
            className="button dark"
            disabled={!status?.configured || !status.allowed || busy}
            onClick={() =>
              void action(async () => {
                const response = await api("/bank/aspsps");
                setBanks(response.banks);
              })
            }
          >
            <Link2 size={16} />
            Conectar banco
          </button>
        </div>
      </div>
      {!connections.length && !loading && (
        <Empty
          title="Elige qué quieres conectar."
          body="Se intentarán recuperar hasta 90 días de movimientos contabilizados, según lo que permita tu banco. Para fechas anteriores, importa un CSV."
        />
      )}
      <div className="bank-connections">
        {connections.map((c) => (
          <section className="panel bank-connection" key={c.id}>
            <div className="panel-title">
              <div>
                <p className="eyebrow">{c.country} / ENABLE BANKING</p>
                <h2>{c.name}</h2>
              </div>
              <span className={`pill ${c.status === "active" ? "green" : ""}`}>
                {statuses[c.status] || c.status}
              </span>
            </div>
            <p className="muted">
              Consentimiento hasta {dates(c.expires)} ·{" "}
              {c.lastSync
                ? `Última sincronización: ${dates(c.lastSync)}`
                : "Todavía sin sincronizar"}
            </p>
            {c.error && <p className="error">{c.error}</p>}
            <div className="bank-linked-accounts">
              {c.accounts.map((a) => (
                <div key={a.id}>
                  <span className="transaction-icon">
                    <Landmark size={18} />
                  </span>
                  <div>
                    <strong>{a.name}</strong>
                    <small>
                      {a.iban || "Identificador protegido"} · {a.currency}
                    </small>
                    <small>
                      {!a.available
                        ? "No incluida en el consentimiento actual"
                        : a.enabled
                          ? state.accounts.find((v) => v.id === a.accountId)
                              ?.name || "Cuenta asociada"
                          : "Sin asociar"}
                      {a.initializing
                        ? " · Saldo pendiente de primera sincronización"
                        : ""}
                    </small>
                  </div>
                  <button
                    className="text-button"
                    disabled={
                      busy ||
                      !a.available ||
                      ["expired", "revoked"].includes(c.status)
                    }
                    onClick={() => {
                      setChoice(a.accountId || "new");
                      setAutomatic(true);
                      setMapping(a);
                    }}
                  >
                    {a.enabled ? "Cambiar" : "Asociar"}
                  </button>
                </div>
              ))}
            </div>
            <div className="bank-actions">
              <button
                className="button dark"
                disabled={
                  busy ||
                  !status?.allowed ||
                  !status.configured ||
                  ["expired", "revoked"].includes(c.status) ||
                  !c.accounts.some((a) => a.enabled)
                }
                onClick={() => void sync(c)}
              >
                <RefreshCw size={15} />
                {busy ? "Procesando…" : "Sincronizar"}
              </button>
              <button
                className="button outline"
                disabled={busy || !status?.allowed || !status.configured}
                onClick={() => void authorize(c.name, c.country, c.id)}
              >
                {c.status === "revoked"
                  ? "Reconectar"
                  : "Renovar consentimiento"}
              </button>
              {(c.status !== "revoked" || c.revocationPending) && (
                <button
                  className="text-button danger"
                  disabled={busy || !status?.allowed || !status.configured}
                  onClick={() => setDisconnect(c)}
                >
                  <Unplug size={15} />
                  {c.revocationPending
                    ? "Reintentar revocación"
                    : "Desconectar"}
                </button>
              )}
            </div>
          </section>
        ))}
      </div>
      {banks && (
        <Modal
          title="Encuentra tu banco."
          subtitle="Esta lista se consulta en tu aplicación de Enable Banking. La disponibilidad depende del entorno y del banco."
          onClose={() => setBanks(null)}
        >
          <label className="search bank-search">
            <Search size={17} />
            <input
              autoFocus
              placeholder="Buscar banco…"
              aria-label="Buscar banco"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <div className="bank-picker">
            {banks
              .filter(
                (b) =>
                  b.psu_types.includes("personal") &&
                  b.name.toLowerCase().includes(search.toLowerCase()),
              )
              .map((b) => (
                <button
                  key={b.country + b.name}
                  disabled={busy}
                  onClick={() => void authorize(b.name, b.country)}
                >
                  <Landmark size={19} />
                  <span>{b.name}</span>
                  <ArrowRight size={16} />
                </button>
              ))}
          </div>
          <p className="form-note">
            Continuarás en Enable Banking y en tu banco para autorizar la
            lectura de saldos y movimientos. FinanX no puede ordenar pagos.
          </p>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </Modal>
      )}
      {mapping && (
        <Modal
          title="Cada cuenta, en su sitio."
          subtitle={`${mapping.name} · ${mapping.iban || "Cuenta protegida"}`}
          onClose={() => {
            if (!busy) setMapping(null);
          }}
        >
          <form onSubmit={map}>
            <Field label="Asociar con">
              <select
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
              >
                <option value="new">Crear una nueva cuenta en FinanX</option>
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.institution} · {a.name}
                  </option>
                ))}
                <option value="none">No sincronizar esta cuenta</option>
              </select>
            </Field>
            {choice === "new" && (
              <>
                <Field label="Nombre de la cuenta">
                  <input
                    name="name"
                    defaultValue={mapping.name}
                    required
                    maxLength={120}
                  />
                </Field>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={automatic}
                    onChange={(e) => setAutomatic(e.target.checked)}
                  />
                  Calcular el saldo inicial con el saldo contabilizado del banco
                </label>
                {!automatic && (
                  <div className="form-grid">
                    <Field label="Fecha del saldo inicial">
                      <input
                        name="date"
                        type="date"
                        defaultValue={syncWindow(null, today()).from}
                        max={today()}
                        required
                      />
                    </Field>
                    <Field label="Saldo antes de los movimientos de esa fecha (€)">
                      <input
                        name="opening"
                        required
                        inputMode="decimal"
                        placeholder="0,00"
                      />
                    </Field>
                  </div>
                )}
                <p className="form-note">
                  {automatic
                    ? "El primer guardado muestra saldo provisional cero. Al sincronizar se calculará el saldo inicial descontando el historial importado; así no se suma dos veces."
                    : "Introduce el saldo anterior a los movimientos de la fecha elegida, no el saldo actual, para no contar el historial dos veces."}
                </p>
              </>
            )}
            <p className="form-note">
              Al asociar una cuenta existente se conserva su saldo inicial.
              Comprueba que su fecha y saldo sean correctos antes de importar el
              historial.
            </p>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="button dark full" disabled={busy}>
              {busy ? "Guardando…" : "Guardar asociación"}
              <Check size={16} />
            </button>
          </form>
        </Modal>
      )}
      {disconnect && (
        <Modal
          title="¿Desconectar este banco?"
          subtitle="Se detendrá la sincronización y se solicitará la revocación al proveedor. Tus cuentas y movimientos ya guardados se conservan."
          onClose={() => setDisconnect(null)}
        >
          <div className="confirm-actions">
            <button
              className="button outline"
              onClick={() => setDisconnect(null)}
            >
              Cancelar
            </button>
            <button
              className="button dark"
              disabled={busy}
              onClick={() =>
                void action(async () => {
                  const r = await api(
                    `/bank/connections/${disconnect.id}/disconnect`,
                    { method: "POST", body: "{}" },
                  );
                  setDisconnect(null);
                  await refresh();
                  notify(
                    r.revocationPending
                      ? "Sincronización detenida. Falta confirmar la revocación con el banco."
                      : "Banco desconectado. Tu historial se conserva.",
                  );
                })
              }
            >
              Desconectar
            </button>
          </div>
          {error && <p className="error">{error}</p>}
        </Modal>
      )}
    </>
  );
}
export function ReviewView({
  state,
  user,
  update,
  onChange,
  notify,
}: {
  state: FinanceState;
  user: string | null;
  update: (fn: (s: FinanceState) => FinanceState) => Promise<boolean>;
  onChange: () => Promise<void>;
  notify: (v: string) => void;
}) {
  const [rules, setRules] = useState<CategorizationRule[]>([]),
    [editingRule, setEditingRule] = useState<CategorizationRule | null>(null),
    [selected, setSelected] = useState<
      FinanceState["transactions"][number] | null
    >(null),
    [saveRule, setSaveRule] = useState(false),
    [categoryChoice, setCategoryChoice] = useState("Otros"),
    [newCategory, setNewCategory] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const refresh = useCallback(async () => {
    if (user) {
      try {
        setRules((await api("/bank/rules")).rules);
      } catch (e) {
        setError((e as Error).message);
      }
    }
  }, [user]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const pending = state.transactions.filter((t) => t.needsReview);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const f = new FormData(e.currentTarget);
    try {
      const category = resolveCategory(state, categoryChoice || newCategory);
      rememberCategory(state, category);
      if (user) {
        await api("/bank/review", {
          method: "POST",
          body: JSON.stringify({
            id: selected!.id,
            category,
            rule: saveRule
              ? {
                  text: String(f.get("match")),
                  type: "contains",
                  priority: Number(f.get("priority") || 0),
                }
              : undefined,
          }),
        });
        await onChange();
        await refresh();
      } else {
        if (
          !(await update((s) => ({
            ...rememberCategory(s, category),
            transactions: s.transactions.map((t) =>
              t.id === selected!.id
                ? { ...t, category, needsReview: false }
                : t,
            ),
          })))
        )
          return;
      }
      setSelected(null);
      notify("Categoría guardada.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section className="panel">
        <PanelTitle
          title={`${pending.length} movimientos por revisar`}
          label="UNA VEZ LO ENSEÑAS. LA PRÓXIMA, SE RECUERDA."
        />
        {pending.length ? (
          pending.map((t) => (
            <div className="transaction-row" key={t.id}>
              <span className="transaction-icon">
                <CircleAlert size={17} />
              </span>
              <div className="transaction-description">
                <strong>{t.description || "Movimiento bancario"}</strong>
                <span>
                  {t.date} ·{" "}
                  {
                    state.accounts.find((a) => a.id === t.accountId)
                      ?.institution
                  }
                </span>
              </div>
              <b className="transaction-amount">
                {t.type === "expense" ? "−" : "+"}
                {money(t.amount)}
              </b>
              <button
                className="text-button"
                onClick={() => {
                  setSaveRule(false);
                  setCategoryChoice(t.category);
                  setNewCategory("");
                  setError("");
                  setSelected(t);
                }}
              >
                Categorizar
              </button>
            </div>
          ))
        ) : (
          <Empty
            title="Todo en su sitio."
            body="Los movimientos bancarios sin regla de categoría aparecerán aquí después de sincronizar."
          />
        )}
      </section>
      <section className="panel bank-rules">
        <PanelTitle
          title="Tus reglas de categoría"
          label="MENOS TRABAJO LA PRÓXIMA VEZ"
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {rules.length ? (
          rules.map((r) => (
            <div className="bank-rule" key={r.id}>
              <span>«{r.match_text}»</span>
              <ArrowRight size={15} />
              <b>{r.category}</b>
              <small>Prioridad {r.priority}</small>
              <button
                className="text-button"
                aria-label={`Editar regla ${r.match_text}`}
                onClick={() => {
                  setError("");
                  setEditingRule(r);
                }}
              >
                <Pencil size={15} /> Editar
              </button>
              <button
                className="icon-button"
                aria-label={`Eliminar regla ${r.match_text}`}
                onClick={async () => {
                  try {
                    await api(`/bank/rules/${r.id}`, { method: "DELETE" });
                    await refresh();
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              >
                <X size={15} />
              </button>
            </div>
          ))
        ) : (
          <p className="muted">
            Al categorizar un movimiento puedes guardar una regla. Se aplica por
            prioridad, sin distinguir mayúsculas ni acentos.
          </p>
        )}
      </section>
      {editingRule && (
        <CategoryRuleForm
          rule={editingRule}
          rules={rules}
          state={state}
          onClose={() => setEditingRule(null)}
          onSaved={async (updated) => {
            await onChange();
            await refresh();
            setEditingRule(null);
            notify(
              updated
                ? `Regla guardada. ${updated} movimientos actualizados.`
                : "Regla guardada.",
            );
          }}
        />
      )}
      {selected && (
        <Modal
          title="Ponle nombre a este gasto."
          subtitle={selected.description}
          onClose={() => {
            if (!busy) setSelected(null);
          }}
        >
          <form onSubmit={submit}>
            <Field label="Categoría">
              <select
                name="category"
                value={categoryChoice}
                disabled={busy}
                onChange={(e) => {
                  setCategoryChoice(e.target.value);
                  setError("");
                }}
              >
                {Array.from(
                  new Set([
                    ...availableCategories(state),
                    ...rules.map((r) => r.category),
                    selected.category,
                  ]),
                ).map((c) => (
                  <option key={c}>{c}</option>
                ))}
                <option value="">+ Crear categoría…</option>
              </select>
            </Field>
            {categoryChoice === "" && (
              <>
                <Field label="Nombre de la nueva categoría">
                  <input
                    autoFocus
                    required
                    maxLength={120}
                    disabled={busy}
                    placeholder="Por ejemplo, Aparcamiento"
                    value={newCategory}
                    onChange={(e) => {
                      setNewCategory(e.target.value);
                      setError("");
                    }}
                  />
                </Field>
                <p className="form-note">
                  Se guardará en tu espacio para usarla en otros movimientos.
                </p>
              </>
            )}
            {user && (
              <>
                <label className="check-label">
                  <input
                    type="checkbox"
                    checked={saveRule}
                    onChange={(e) => setSaveRule(e.target.checked)}
                  />
                  Aplicar siempre a conceptos que contengan…
                </label>
                {saveRule && (
                  <>
                    <Field label="Texto que identificar">
                      <input
                        name="match"
                        required
                        minLength={2}
                        maxLength={120}
                        defaultValue={
                          selected.description.split(" ").filter(Boolean)[0] ||
                          ""
                        }
                      />
                    </Field>
                    <Field label="Prioridad de la regla">
                      <input
                        name="priority"
                        type="number"
                        min={-100}
                        max={100}
                        defaultValue={0}
                      />
                    </Field>
                    <p className="form-note">
                      Se categorizarán también los movimientos pendientes que
                      coincidan. Una prioridad mayor gana cuando coinciden
                      varias reglas.
                    </p>
                  </>
                )}
              </>
            )}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button className="button dark full" disabled={busy}>
              {busy ? "Guardando…" : "Guardar categoría"}
            </button>
          </form>
        </Modal>
      )}
    </>
  );
}

function CategoryRuleForm({
  rule,
  rules,
  state,
  onClose,
  onSaved,
}: {
  rule: CategorizationRule;
  rules: CategorizationRule[];
  state: FinanceState;
  onClose: () => void;
  onSaved: (updated: number) => Promise<void>;
}) {
  const [text, setText] = useState(rule.match_text);
  const [type, setType] = useState(rule.match_type);
  const [priority, setPriority] = useState(String(rule.priority));
  const [category, setCategory] = useState(rule.category);
  const [newCategory, setNewCategory] = useState("");
  const [applyExisting, setApplyExisting] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  let resolvedCategory = "";
  try {
    resolvedCategory = resolveCategory(state, category || newCategory);
  } catch {}
  const edited = {
    ...rule,
    match_text: normalize(text),
    match_type: type,
    priority: Number(priority),
    category: resolvedCategory,
  };
  const affected =
    edited.match_text.length >= 2 && resolvedCategory
      ? applyEditedCategoryRule(state.transactions, rules, edited).filter(
          (t, i) => t !== state.transactions[i],
        ).length
      : 0;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    try {
      const name = resolveCategory(state, category || newCategory);
      rememberCategory(state, name);
      if (edited.match_text.length < 2)
        throw new Error(
          "Escribe al menos dos caracteres para identificar el concepto.",
        );
      setBusy(true);
      const result = await api(`/bank/rules/${rule.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          rule: { ...edited, category: name },
          previous: rule,
          applyExisting,
        }),
      });
      await onSaved(result.updated);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title="Editar regla de categoría"
      subtitle="Ajusta cómo se clasifican los movimientos que coincidan."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form onSubmit={submit}>
        <Field label="Texto que identificar">
          <input
            autoFocus
            required
            minLength={2}
            maxLength={120}
            value={text}
            disabled={busy}
            onChange={(e) => setText(e.target.value)}
          />
        </Field>
        <Field label="Coincidencia">
          <select
            value={type}
            disabled={busy}
            onChange={(e) =>
              setType(e.target.value as CategorizationRule["match_type"])
            }
          >
            <option value="contains">El concepto contiene</option>
            <option value="starts_with">El concepto empieza por</option>
            <option value="exact">El concepto es exactamente</option>
          </select>
        </Field>
        <Field label="Categoría">
          <select
            value={category}
            disabled={busy}
            onChange={(e) => setCategory(e.target.value)}
          >
            {Array.from(
              new Set([
                ...availableCategories(state),
                ...rules.map((r) => r.category),
              ]),
            ).map((c) => (
              <option key={c}>{c}</option>
            ))}
            <option value="">+ Crear categoría…</option>
          </select>
        </Field>
        {category === "" && (
          <Field label="Nombre de la nueva categoría">
            <input
              autoFocus
              required
              maxLength={120}
              placeholder="Por ejemplo, Comer fuera"
              value={newCategory}
              disabled={busy}
              onChange={(e) => setNewCategory(e.target.value)}
            />
          </Field>
        )}
        <Field label="Prioridad de la regla">
          <input
            type="number"
            required
            min={-100}
            max={100}
            value={priority}
            disabled={busy}
            onChange={(e) => setPriority(e.target.value)}
          />
        </Field>
        <label className="check-label">
          <input
            type="checkbox"
            checked={applyExisting}
            disabled={busy}
            onChange={(e) => setApplyExisting(e.target.checked)}
          />
          Actualizar también los movimientos existentes
        </label>
        <p className="form-note" aria-live="polite">
          {applyExisting
            ? `${affected === 1 ? "Se actualizará 1 movimiento" : `Se actualizarán ${affected} movimientos`} con esta regla, respetando la prioridad de las demás reglas. Las transferencias entre cuentas se conservan.`
            : "El cambio se aplicará a futuras importaciones bancarias. Los movimientos ya guardados se conservan."}
        </p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="button dark full" disabled={busy}>
          {busy ? "Guardando…" : "Guardar regla"}
        </button>
      </form>
    </Modal>
  );
}
