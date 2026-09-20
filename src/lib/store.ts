import { useCallback, useEffect, useRef, useState } from "react";
import { materialize, stateSchema, type FinanceState } from "./domain";
import { demoState } from "./seed";
const KEY = "finanx-demo-v1";
export async function api(path: string, init?: RequestInit) {
  const r = await fetch(new URL("./api" + path, document.baseURI), {
    ...init,
    headers: { "Content-Type": "application/json", ...init?.headers },
  });
  const body = await r.json().catch(() => ({
    error:
      "El servicio privado no está disponible. Puedes seguir usando la demo.",
  }));
  if (!r.ok)
    throw new Error(body.error || "No se ha podido completar la operación");
  return body;
}
function loadDemo() {
  try {
    const raw = sessionStorage.getItem(KEY);
    return materialize(raw ? stateSchema.parse(JSON.parse(raw)) : demoState());
  } catch {
    return materialize(demoState());
  }
}
export function useFinance(onError: (s: string) => void) {
  const [state, setState] = useState<FinanceState>(loadDemo),
    [user, setUser] = useState<string | null>(null),
    [ready, setReady] = useState(false),
    [saving, setSaving] = useState(false);
  const revision = useRef(0),
    authEpoch = useRef(0),
    locked = useRef(false),
    current = useRef(state);
  current.current = state;
  useEffect(() => {
    let alive = true;
    api("/session")
      .then(async (session) => {
        if (session.user) {
          const data = await api("/state");
          if (alive) {
            setUser(session.user);
            revision.current = data.revision;
            setState(stateSchema.parse(data.state));
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setReady(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  async function update(fn: (s: FinanceState) => FinanceState) {
    if (locked.current) {
      onError("Espera a que termine el guardado anterior.");
      return false;
    }
    try {
      const next = stateSchema.parse(fn(current.current));
      if (user) {
        locked.current = true;
        setSaving(true);
        const data = await api("/state", {
          method: "PUT",
          body: JSON.stringify({ state: next, revision: revision.current }),
        });
        revision.current = data.revision;
      } else {
        sessionStorage.setItem(KEY, JSON.stringify(next));
      }
      current.current = next;
      setState(next);
      return true;
    } catch (e) {
      onError(e instanceof Error ? e.message : "No se pudo guardar");
      return false;
    } finally {
      locked.current = false;
      setSaving(false);
    }
  }
  async function login(email: string, password: string, register: boolean) {
    authEpoch.current++;
    await api(register ? "/register" : "/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    const data = await api("/state");
    revision.current = data.revision;
    setUser(email);
    setState(stateSchema.parse(data.state));
  }
  async function logout() {
    authEpoch.current++;
    await api("/logout", { method: "POST" });
    setUser(null);
    setState(loadDemo());
  }
  const reload = useCallback(async () => {
    if (!user) return;
    const epoch = authEpoch.current;
    const data = await api("/state");
    if (epoch === authEpoch.current && data.revision >= revision.current) {
      revision.current = data.revision;
      const next = stateSchema.parse(data.state);
      current.current = next;
      setState(next);
    }
  }, [user]);
  return { state, user, ready, saving, update, login, logout, reload };
}
