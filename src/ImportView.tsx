import { useMemo, useRef, useState } from "react";
import Papa from "papaparse";
import {
  UploadCloud,
  FileSpreadsheet,
  ArrowRight,
  CheckCircle2,
} from "lucide-react";
import { Empty, Field, download } from "./components";
import {
  fingerprint,
  money,
  parseDate,
  parseMoney,
  today,
  type FinanceState,
  type Transaction,
} from "./lib/domain";
type Mapping = {
  date: string;
  amount: string;
  description: string;
  category: string;
  direction: string;
};
export default function ImportView({
  state,
  update,
  notify,
}: {
  state: FinanceState;
  update: (fn: (s: FinanceState) => FinanceState) => Promise<boolean>;
  notify: (s: string) => void;
}) {
  const [rows, setRows] = useState<Record<string, string>[]>([]),
    [headers, setHeaders] = useState<string[]>([]),
    [filename, setFilename] = useState(""),
    [error, setError] = useState(""),
    [account, setAccount] = useState(state.accounts[0]?.id || ""),
    [excluded, setExcluded] = useState<Set<number>>(new Set()),
    [busy, setBusy] = useState(false);
  const [mapping, setMapping] = useState<Mapping>({
    date: "",
    amount: "",
    description: "",
    category: "",
    direction: "",
  });
  const input = useRef<HTMLInputElement>(null);
  async function load(file: File) {
    setError("");
    try {
      if (file.size > 2 * 1024 * 1024)
        throw Error("El archivo no puede superar 2 MB.");
      const bytes = await file.arrayBuffer();
      let content = new TextDecoder("utf-8").decode(bytes);
      if (content.includes("\uFFFD"))
        content = new TextDecoder("windows-1252").decode(bytes);
      const parsed = Papa.parse<Record<string, string>>(content, {
        header: true,
        skipEmptyLines: "greedy",
        transformHeader: (h) => h.replace(/^\uFEFF/, "").trim(),
      });
      if (parsed.errors.length)
        throw Error(`No se ha podido leer el CSV: ${parsed.errors[0].message}`);
      if (parsed.data.length > 5000)
        throw Error("Importa como máximo 5.000 movimientos cada vez.");
      const hs = parsed.meta.fields || [];
      if (hs.length < 2)
        throw Error(
          "El archivo debe contener cabeceras y al menos dos columnas.",
        );
      setRows(parsed.data);
      setHeaders(hs);
      setFilename(file.name);
      setExcluded(new Set());
      const find = (p: RegExp) => hs.find((h) => p.test(h)) || "";
      let saved: Partial<Mapping> = {};
      try {
        saved = JSON.parse(localStorage.getItem("finanx-csv-mapping") || "{}");
      } catch {}
      const inferred = {
        date: find(/fecha|date/i),
        amount: find(/importe|amount/i),
        description: find(/descrip|note|concept|nota/i),
        category: find(/categ/i),
        direction: find(/direction|tipo|type/i),
      };
      setMapping(
        Object.fromEntries(
          Object.entries(inferred).map(([k, v]) => [
            k,
            hs.includes(saved[k as keyof Mapping] || "")
              ? saved[k as keyof Mapping]
              : v,
          ]),
        ) as Mapping,
      );
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const preview = useMemo(() => {
    const seen = new Set(
      state.transactions.map((t) => t.fingerprint || fingerprint(t)),
    );
    return rows.map((row, index) => {
      try {
        const signed = parseMoney(row[mapping.amount] || ""),
          direction = (row[mapping.direction] || "").toLowerCase();
        if (/transfer|traspaso/.test(direction))
          throw Error(
            "Registra las transferencias entre cuentas desde «Añadir movimiento».",
          );
        const type: Transaction["type"] = /expense|gasto|debito|débito/.test(
          direction,
        )
          ? "expense"
          : /income|ingreso|credito|crédito/.test(direction)
            ? "income"
            : signed < 0
              ? "expense"
              : "income";
        if (signed === 0) throw Error("Importe cero");
        const tx: Transaction = {
          id: crypto.randomUUID(),
          accountId: account,
          type,
          amount: Math.abs(signed),
          date: parseDate(row[mapping.date] || ""),
          description: row[mapping.description] || "",
          category: row[mapping.category]?.trim() || "Otros",
        };
        tx.fingerprint = fingerprint(tx);
        const duplicate = seen.has(tx.fingerprint);
        seen.add(tx.fingerprint);
        return { index, tx, duplicate, error: "" };
      } catch (e) {
        return {
          index,
          tx: null,
          duplicate: false,
          error: (e as Error).message,
        };
      }
    });
  }, [rows, mapping, account, state.transactions]);
  const valid = preview.filter(
    (p) => p.tx && !p.duplicate && !excluded.has(p.index),
  );
  async function commit() {
    setBusy(true);
    try {
      const imports = valid.map((p) => p.tx!);
      if (
        await update((s) => ({
          ...s,
          transactions: [...s.transactions, ...imports],
        }))
      ) {
        try {
          localStorage.setItem("finanx-csv-mapping", JSON.stringify(mapping));
        } catch {}
        notify(`${imports.length} movimientos importados`);
        setRows([]);
        setFilename("");
      }
    } finally {
      setBusy(false);
    }
  }
  if (!state.accounts.length)
    return (
      <Empty
        title="Primero, una cuenta."
        body="Crea una cuenta en la sección Cuentas para asignar los movimientos del archivo."
      />
    );
  return (
    <>
      <div className="import-intro">
        <div>
          <p className="eyebrow">DE TU BANCO A TU PERSPECTIVA</p>
          <h2>
            Menos teclear.
            <br />
            <em>Más claridad.</em>
          </h2>
          <p>
            Trae tus movimientos desde Wallet o desde tu banco. Revisa cada fila
            antes de añadirla.
          </p>
        </div>
        <div className="import-steps">
          <p>
            <b>01</b> Sube tu archivo CSV
          </p>
          <p>
            <b>02</b> Conecta las columnas
          </p>
          <p>
            <b>03</b> Revisa e importa
          </p>
        </div>
      </div>
      <input
        ref={input}
        type="file"
        accept=".csv,text/csv"
        hidden
        onChange={(e) => {
          if (e.target.files?.[0]) void load(e.target.files[0]);
          e.target.value = "";
        }}
      />
      <button
        className="dropzone"
        onClick={() => input.current?.click()}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files[0]) void load(e.dataTransfer.files[0]);
        }}
      >
        <UploadCloud size={36} strokeWidth={1.2} />
        <strong>{filename || "Arrastra tu CSV hasta aquí"}</strong>
        <span>o selecciona un archivo · CSV, hasta 2 MB</span>
      </button>
      <button
        className="text-button"
        onClick={() =>
          download(
            "ejemplo-finanx.csv",
            `fecha;importe;descripcion;categoria\n${today()};-25,50;Compra de ejemplo;Alimentación`,
            "text/csv;charset=utf-8",
          )
        }
      >
        Descargar CSV de ejemplo <FileSpreadsheet size={16} />
      </button>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {rows.length > 0 && (
        <section className="panel import-panel">
          <h2>Conecta tus columnas</h2>
          <div className="mapping-grid">
            <Field label="Cuenta de destino">
              <select
                value={account}
                onChange={(e) => setAccount(e.target.value)}
              >
                {state.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.institution} · {a.name}
                  </option>
                ))}
              </select>
            </Field>
            {Object.entries({
              date: "Fecha *",
              amount: "Importe *",
              description: "Concepto",
              category: "Categoría",
              direction: "Tipo de movimiento",
            }).map(([key, label]) => (
              <Field key={key} label={label}>
                <select
                  value={mapping[key as keyof Mapping]}
                  onChange={(e) =>
                    setMapping({ ...mapping, [key]: e.target.value })
                  }
                >
                  <option value="">Sin columna</option>
                  {headers.map((h) => (
                    <option key={h}>{h}</option>
                  ))}
                </select>
              </Field>
            ))}
          </div>
          <p className="muted">
            Sin columna de tipo: negativo = gasto; positivo = ingreso. Los
            duplicados se comparan por cuenta, fecha, importe, dirección y
            concepto.
          </p>
          <div className="import-summary">
            <span>
              <CheckCircle2 size={17} />
              {valid.length} nuevos
            </span>
            <span>{preview.filter((p) => p.duplicate).length} duplicados</span>
            <span>{preview.filter((p) => p.error).length} con errores</span>
          </div>
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Incluir</th>
                  <th>Fecha</th>
                  <th>Concepto</th>
                  <th>Importe</th>
                  <th>Estado</th>
                </tr>
              </thead>
              <tbody>
                {preview.slice(0, 500).map((p) => (
                  <tr key={p.index}>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Importar fila ${p.index + 1}`}
                        disabled={!p.tx || p.duplicate}
                        checked={
                          Boolean(p.tx) &&
                          !p.duplicate &&
                          !excluded.has(p.index)
                        }
                        onChange={() =>
                          setExcluded((prev) => {
                            const next = new Set(prev);
                            if (next.has(p.index)) next.delete(p.index);
                            else next.add(p.index);
                            return next;
                          })
                        }
                      />
                    </td>
                    <td>{p.tx?.date || "—"}</td>
                    <td>{p.tx?.description || "—"}</td>
                    <td>
                      {p.tx
                        ? money(
                            p.tx.amount * (p.tx.type === "expense" ? -1 : 1),
                          )
                        : "—"}
                    </td>
                    <td>{p.error || (p.duplicate ? "Duplicado" : "Listo")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.length > 500 && (
            <p>
              Vista de las primeras 500 filas. Se importan todas las filas
              válidas seleccionadas.
            </p>
          )}
          <button
            className="button dark"
            disabled={!valid.length || busy}
            onClick={() => void commit()}
          >
            {busy ? "Importando…" : `Importar ${valid.length} movimientos`}
            <ArrowRight size={17} />
          </button>
        </section>
      )}
    </>
  );
}
