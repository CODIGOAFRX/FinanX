# FinanX — Especificación técnica

**Documento de diseño para implementación.**
Versión 1.0 · Septiembre 2026

Este documento describe por completo una aplicación web de control financiero personal.
Está escrito para que un desarrollador (humano o LLM) pueda implementarlo sin tener que
tomar decisiones de arquitectura por su cuenta. La prosa está en español; **todos los
identificadores de código, nombres de tabla, columnas y clases van en inglés**.

---

## 0. El problema que resuelve (leer antes de programar nada)

El usuario ha intentado llevar su control económico en Excel varias veces y **siempre ha
fracasado**, por dos motivos concretos:

1. **Registrar cada movimiento era un coñazo.** Demasiados clics, demasiadas columnas.
2. **Se olvidaba de que el Excel existía.** No había nada que le hiciera volver.

Estos dos fallos son los requisitos de producto más importantes de todo el documento.
Cualquier decisión técnica que aumente la fricción de registro o que no dé un motivo para
volver a abrir la app **es una decisión equivocada**, por muy elegante que sea.

De ahí salen los tres principios de diseño:

| Principio | Qué implica en la práctica |
|---|---|
| **Apuntar un gasto cuesta menos de 5 segundos** | Una sola pantalla. Teclado numérico primero. Categoría opcional con valor por defecto inteligente. Nunca un formulario largo. |
| **Abrir la app siempre enseña algo nuevo** | La pantalla de inicio nunca está vacía ni es una tabla en bruto: siempre responde a una pregunta ("¿voy mejor o peor que el mes pasado?"). |
| **Lo que se repite no se escribe dos veces** | Los gastos fijos se generan solos. El usuario no vuelve a teclear el alquiler nunca más. |

---

## 1. Alcance

### Dentro de la v1

- Cuenta de usuario con inicio de sesión.
- Registro de ingresos y gastos, con categorías y cuentas.
- Gastos fijos recurrentes que se generan automáticamente.
- Transferencias entre cuentas propias (que **no** cuentan como ingreso ni gasto).
- Panel con comparativas mes actual contra mes anterior **al mismo día**.
- Importación de CSV (exportado desde la app Wallet, que el usuario ya usa y sí está
  sincronizada con sus bancos).
- Diseño responsive real: móvil primero, escritorio después.
- PWA instalable con recordatorio diario.

### Fuera de la v1 (no implementar)

- Conexión directa a APIs bancarias / PSD2 (Tink, GoCardless, Plaid). Descartado a
  propósito: requiere alta como entidad regulada o contratar un agregador de pago, y el
  usuario ya cubre esa necesidad con Wallet + importación CSV.
- Multidivisa con conversión automática. v1 es **solo EUR**.
- Cuentas compartidas entre varios usuarios.
- Inversiones, carteras, cotizaciones.
- Presupuestos por categoría con alertas (dejar el modelo preparado, no la UI).

---

## 2. Stack tecnológico

| Capa | Elección | Motivo |
|---|---|---|
| Framework | **Next.js 15+ (App Router) + TypeScript en modo estricto** | Un solo proyecto para UI y API. Server Components reducen el JavaScript que llega al móvil. |
| Estilos | **Tailwind CSS** | Rápido para responsive, que es requisito duro. |
| Base de datos | **Supabase (PostgreSQL)** | Plan gratuito suficiente. Postgres de verdad, no un juguete. |
| Autenticación | **Supabase Auth** | Resuelve el requisito de "iniciar sesión" sin construir gestión de sesiones, hash de contraseñas ni recuperación de cuenta a mano. |
| Gráficas | **Recharts** | Declarativa, se integra bien con React, responsive por defecto. |
| Fechas | **date-fns** (con `date-fns-tz`) | Ligera y con API funcional. **No usar `moment`** (obsoleta) ni `Date` a pelo para aritmética de meses. |
| Tests | **Vitest** | Rápido, compatible con el ecosistema Vite/Next. |
| Despliegue | **Vercel** | Plan gratuito, integración directa con Next.js. |

> **Nota sobre el coste:** todo el stack tiene plan gratuito permanente suficiente para un
> usuario único. No introducir ninguna dependencia de pago.

### Estructura de carpetas

```
FinanX/
├── src/
│   ├── app/                        # Rutas (App Router)
│   │   ├── (auth)/login/
│   │   ├── (app)/
│   │   │   ├── page.tsx            # Dashboard
│   │   │   ├── movimientos/
│   │   │   ├── fijos/
│   │   │   ├── categorias/
│   │   │   ├── cuentas/
│   │   │   ├── analisis/
│   │   │   ├── importar/
│   │   │   └── ajustes/
│   │   └── api/
│   ├── components/
│   │   ├── ui/                     # Botones, inputs, modales
│   │   ├── charts/
│   │   └── quick-add/
│   ├── lib/
│   │   ├── domain/                 # ⚠️ LÓGICA PURA, SIN I/O — ver §4
│   │   ├── repositories/           # Único sitio que habla con Supabase
│   │   ├── services/               # Orquestación: repos + domain
│   │   └── supabase/               # Clientes (browser / server)
│   └── types/
├── supabase/migrations/            # SQL versionado
└── tests/
```

> **Regla de arquitectura innegociable:** `lib/domain/` no importa nada de Supabase, de
> Next.js ni de React. Es TypeScript puro que recibe datos y devuelve datos. Es la única
> forma de poder testear el cálculo del dinero sin levantar una base de datos, y todos los
> bugs caros de esta app van a estar ahí.

---

## 3. Modelo de datos

### 3.1 Regla número uno: el dinero es un entero

**Todos los importes se guardan como `BIGINT` en céntimos.** Nunca `FLOAT`, `REAL` ni
`DOUBLE PRECISION`.

Motivo: en coma flotante, `0.1 + 0.2 === 0.30000000000000004`. En una app de finanzas eso
produce descuadres de un céntimo que van creciendo y destruyen la confianza del usuario en
los totales. Se usa `NUMERIC(12,2)` solo si se prefiere decimal exacto de Postgres, pero
**la capa de TypeScript trabaja siempre en céntimos enteros**, porque el `number` de
JavaScript es coma flotante.

Conversión: solo en la frontera de presentación (`Money.format()`) y de entrada
(`Money.fromInput()`).

### 3.2 Esquema SQL

```sql
-- ─────────────────────────────────────────────
-- PROFILES
-- ─────────────────────────────────────────────
create table profiles (
  id                uuid primary key references auth.users(id) on delete cascade,
  display_name      text,
  currency          char(3)     not null default 'EUR',
  -- Día en que empieza el "mes" del usuario. 1 = mes natural.
  -- Si cobra el 25, puede poner 25 y la app cuadra con su nómina.
  month_start_day   smallint    not null default 1
                    check (month_start_day between 1 and 28),
  timezone          text        not null default 'Europe/Madrid',
  reminder_hour     smallint    check (reminder_hour between 0 and 23),
  created_at        timestamptz not null default now()
);

-- ─────────────────────────────────────────────
-- ACCOUNTS
-- ─────────────────────────────────────────────
create type account_type as enum ('checking','savings','cash','card');

create table accounts (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  name                 text not null,
  type                 account_type not null default 'checking',
  opening_balance_cents bigint not null default 0,
  -- Fecha a partir de la cual los movimientos cuentan sobre el saldo inicial
  opening_date         date not null default current_date,
  color                text,
  is_archived          boolean not null default false,
  created_at           timestamptz not null default now()
);
create index on accounts (user_id) where not is_archived;

-- ─────────────────────────────────────────────
-- CATEGORIES
-- ─────────────────────────────────────────────
create type flow_direction as enum ('income','expense');

create table categories (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  direction   flow_direction not null,
  -- 'fixed'  → recurrente y poco negociable (alquiler, luz, seguro)
  -- 'variable' → discrecional (comida fuera, ocio, compras)
  nature      text not null default 'variable' check (nature in ('fixed','variable')),
  parent_id   uuid references categories(id) on delete set null,
  color       text,
  icon        text,
  is_archived boolean not null default false,
  created_at  timestamptz not null default now(),
  unique (user_id, name, direction)
);
create index on categories (user_id, direction) where not is_archived;

-- ─────────────────────────────────────────────
-- RECURRING RULES  (gastos e ingresos fijos)
-- ─────────────────────────────────────────────
create type recurrence_frequency as enum ('weekly','monthly','quarterly','yearly');

create table recurring_rules (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  account_id        uuid not null references accounts(id) on delete cascade,
  category_id       uuid not null references categories(id) on delete restrict,
  direction         flow_direction not null,
  amount_cents      bigint not null check (amount_cents > 0),
  description       text not null,
  frequency         recurrence_frequency not null default 'monthly',
  -- Para 'monthly'/'quarterly'/'yearly': día del mes (1-31). Se recorta si el mes es corto.
  day_of_month      smallint check (day_of_month between 1 and 31),
  -- Para 'weekly': 0=domingo … 6=sábado
  day_of_week       smallint check (day_of_week between 0 and 6),
  start_date        date not null,
  end_date          date,
  last_generated_on date,
  is_active         boolean not null default true,
  created_at        timestamptz not null default now()
);
create index on recurring_rules (user_id) where is_active;

-- ─────────────────────────────────────────────
-- TRANSACTIONS
-- ─────────────────────────────────────────────
create table transactions (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  account_id        uuid not null references accounts(id) on delete cascade,
  category_id       uuid references categories(id) on delete set null,
  direction         flow_direction not null,
  amount_cents      bigint not null check (amount_cents > 0),
  -- DATE sin hora, a propósito: una compra pertenece a un día, no a un instante.
  occurred_on       date not null,
  description       text,
  notes             text,
  recurring_rule_id uuid references recurring_rules(id) on delete set null,
  -- Huella para detectar duplicados al importar CSV. Ver §7.
  import_fingerprint text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index on transactions (user_id, occurred_on desc);
create index on transactions (user_id, category_id, occurred_on);
create unique index on transactions (user_id, import_fingerprint)
  where import_fingerprint is not null;

-- ─────────────────────────────────────────────
-- TRANSFERS  (entre cuentas propias)
-- ─────────────────────────────────────────────
create table transfers (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  from_account_id uuid not null references accounts(id) on delete cascade,
  to_account_id   uuid not null references accounts(id) on delete cascade,
  amount_cents    bigint not null check (amount_cents > 0),
  occurred_on     date not null,
  description     text,
  created_at      timestamptz not null default now(),
  check (from_account_id <> to_account_id)
);
create index on transfers (user_id, occurred_on desc);

-- ─────────────────────────────────────────────
-- BUDGETS  (modelo preparado, UI fuera de v1)
-- ─────────────────────────────────────────────
create table budgets (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  category_id  uuid not null references categories(id) on delete cascade,
  period_start date not null,
  limit_cents  bigint not null check (limit_cents > 0),
  unique (user_id, category_id, period_start)
);
```

> **Por qué `transfers` es una tabla aparte y no dos `transactions`:** si mover 200€ de la
> cuenta corriente al ahorro se guarda como un gasto y un ingreso, el panel dirá que el
> usuario ha gastado 200€ más este mes. Es mentira, y es el error más común en este tipo de
> apps. Las transferencias mueven saldo entre cuentas pero **nunca** entran en los totales
> de ingreso o gasto.

### 3.3 Seguridad: Row Level Security

**Obligatorio. Sin esto, cualquier usuario autenticado puede leer las finanzas de todos los
demás.** Activar RLS en las seis tablas y aplicar la misma política:

```sql
alter table profiles        enable row level security;
alter table accounts        enable row level security;
alter table categories      enable row level security;
alter table recurring_rules enable row level security;
alter table transactions    enable row level security;
alter table transfers       enable row level security;
alter table budgets         enable row level security;

-- Repetir para cada tabla (en profiles la columna es "id", no "user_id"):
create policy "owner_all" on transactions
  for all
  using      (auth.uid() = user_id)
  with check (auth.uid() = user_id);
```

Escribir un test de integración que, con dos usuarios distintos, confirme que el usuario B
recibe cero filas al consultar los datos del usuario A.

---

## 4. Capa de dominio: clases

Todo en `src/lib/domain/`. TypeScript puro, sin dependencias de framework ni de red.

### 4.1 `Money` — objeto de valor

Evita el bug de la coma flotante encapsulando los céntimos. **Inmutable.**

```ts
class Money {
  private constructor(readonly cents: number) {}

  static fromCents(cents: number): Money;
  /** Parsea entrada de usuario: "12,50", "12.50", "1.234,56" → Money */
  static fromInput(raw: string): Money;
  static zero(): Money;

  add(other: Money): Money;
  subtract(other: Money): Money;
  /** Multiplica y redondea a céntimo (half-up). Para proyecciones y prorrateos. */
  multiply(factor: number): Money;

  isZero(): boolean;
  isNegative(): boolean;
  compare(other: Money): -1 | 0 | 1;

  /** "1.234,56 €" con locale es-ES */
  format(opts?: { showSign?: boolean; compact?: boolean }): string;
  toCents(): number;
}
```

### 4.2 `BudgetPeriod` — el mes del usuario

El concepto más delicado de la app, porque el "mes" del usuario puede no empezar el día 1.

```ts
class BudgetPeriod {
  readonly start: Date;   // inclusive
  readonly end: Date;     // inclusive

  /** Periodo que contiene `reference`, según el día de inicio del usuario. */
  static containing(reference: Date, monthStartDay: number, tz: string): BudgetPeriod;

  previous(): BudgetPeriod;
  next(): BudgetPeriod;

  get totalDays(): number;
  /** Días transcurridos incluyendo hoy. Si el periodo ya cerró → totalDays. */
  elapsedDays(asOf: Date): number;
  daysRemaining(asOf: Date): number;

  /**
   * CLAVE PARA LA COMPARATIVA.
   * Devuelve la ventana del periodo anterior con el MISMO número de días
   * transcurridos, para poder comparar "día 20 contra día 20".
   */
  equivalentWindowInPrevious(asOf: Date): { start: Date; end: Date };

  contains(date: Date): boolean;
}
```

**Casos límite que hay que implementar y testear explícitamente:**

| Caso | Regla |
|---|---|
| `month_start_day = 1` | Mes natural. El periodo va del 1 al último día. |
| `month_start_day = 25`, hoy es 10 de marzo | El periodo es 25 feb → 24 mar. Hoy es el día 14 del periodo. |
| Periodo anterior más corto que el actual | Comparar por **días transcurridos**, no por número de día. Día 20 de un mes de 31 vs día 20 de uno de 28 son ambos "el día 20 transcurrido": correcto. |
| `equivalentWindowInPrevious` se sale del periodo anterior | Recortar al último día del periodo anterior. Devolver también `wasTruncated: true` para que la UI pueda avisar. |
| Zona horaria | "Hoy" se calcula **siempre** en `profile.timezone`, no en UTC ni en la hora del servidor. Alguien que apunta un gasto a las 00:30 en Madrid debe verlo en el día correcto. |

### 4.3 `RecurrenceExpander` — generar los fijos

```ts
class RecurrenceExpander {
  /** Fechas en las que la regla debe disparar dentro de [from, to]. */
  static occurrencesBetween(rule: RecurringRule, from: Date, to: Date): Date[];
  /** Siguiente disparo estrictamente posterior a `after`. */
  static nextOccurrence(rule: RecurringRule, after: Date): Date | null;
}
```

**Regla de recorte obligatoria:** si `day_of_month = 31` y el mes tiene 30 días, la
ocurrencia es el **día 30** (último del mes). En febrero, el 28 o el 29. Nunca desbordar al
mes siguiente — un `new Date(2026, 1, 31)` en JavaScript devuelve el 3 de marzo, y ese es
un bug clásico que hay que evitar de forma explícita.

**Idempotencia:** la generación se apoya en `recurring_rules.last_generated_on`. Ejecutar
la generación dos veces el mismo día **no** debe crear movimientos duplicados. Añadir
además una restricción única lógica sobre `(recurring_rule_id, occurred_on)`.

**Cuándo se ejecuta:** de forma perezosa, al cargar el dashboard. Se comprueba si hay
ocurrencias pendientes hasta hoy y se materializan antes de calcular nada. No hace falta un
cron; así funciona también si el usuario no abre la app en dos semanas.

**Los fijos se crean como movimientos normales editables.** Si la luz sale 162€ en vez de
los 150€ previstos, el usuario corrige ese movimiento concreto y la regla sigue igual.

### 4.4 `PeriodComparison` — el motor del panel

Esta es **la función que justifica que la app exista**. Es lo que el Excel nunca le dio.

```ts
interface ComparisonResult {
  current:  { window: DateRange; income: Money; expense: Money; net: Money };
  previous: { window: DateRange; income: Money; expense: Money; net: Money };

  expenseDelta:        Money;    // actual − anterior (positivo = gastando más)
  expenseDeltaPercent: number | null;  // null si el anterior era 0
  incomeDelta:         Money;
  netDelta:            Money;

  elapsedDays:   number;
  remainingDays: number;
  wasTruncated:  boolean;
}

class PeriodComparison {
  static compute(
    transactions: Transaction[],   // ya filtradas al rango necesario
    period: BudgetPeriod,
    asOf: Date
  ): ComparisonResult;
}
```

**Las transferencias se excluyen** de estos sumatorios. No son ingreso ni gasto.

La UI traduce el resultado a una frase directa, que es lo que el usuario lee primero:

> **Vas 47,30 € por encima** del mes pasado a estas alturas.

### 4.5 `SpendingPace` — proyección de cierre

```ts
class SpendingPace {
  /**
   * Proyecta el gasto a cierre de periodo.
   * Gastos variables → se extrapolan por ritmo diario.
   * Gastos fijos pendientes → se suman enteros, no se prorratean.
   *   (si el alquiler sale el día 1 y hoy es 20, no tiene sentido extrapolarlo)
   */
  static project(
    period: BudgetPeriod,
    asOf: Date,
    variableSpentSoFar: Money,
    pendingFixed: Money,
    expectedIncome: Money
  ): {
    projectedExpense: Money;
    projectedNet: Money;
    dailyRate: Money;
    /** Lo que queda disponible por día para acabar el mes en cero. */
    safeDailyAllowance: Money;
  };
}
```

### 4.6 `BalanceCalculator`

```ts
class BalanceCalculator {
  /** Saldo de una cuenta a una fecha: apertura + ingresos − gastos ± transferencias. */
  static accountBalanceAsOf(account: Account, txs: Transaction[], transfers: Transfer[], asOf: Date): Money;
  static totalBalance(accounts: Account[], ..., asOf: Date): Money;
  /** Saldo total menos los fijos del periodo que aún no han salido. El número honesto. */
  static availableBalance(totalBalance: Money, pendingFixed: Money): Money;
}
```

### 4.7 `CategoryBreakdown`

```ts
class CategoryBreakdown {
  static byCategory(txs: Transaction[], direction: FlowDirection): CategoryTotal[];
  /** Cada categoría contra su media de los N periodos anteriores. */
  static versusAverage(current: Transaction[], history: Transaction[][], periods: number): CategoryDelta[];
}
```

### 4.8 `AnomalyDetector`

```ts
class AnomalyDetector {
  /**
   * Movimientos notablemente mayores de lo normal en su categoría.
   * Criterio: importe > 2 × mediana histórica de esa categoría, con un mínimo
   * de 6 movimientos previos para que la mediana signifique algo.
   * Usar MEDIANA, no media: un único gasto enorme contamina la media.
   */
  static findUnusual(recent: Transaction[], history: Transaction[]): Anomaly[];
}
```

---

## 5. Los cálculos que dan valor

Esto es lo que el usuario pidió: *"tablas que de verdad sean útiles"*. Ocho bloques, en
orden de importancia. Si hay que recortar, se recorta por abajo.

### 1. Comparativa a día de hoy (el bloque protagonista)

```
                    Este mes (día 20)    Mes pasado (día 20)    Diferencia
Ingresos                  1.450,00 €             1.450,00 €          0,00 €
Gastos                    1.312,40 €             1.265,10 €        +47,30 €  ▲
─────────────────────────────────────────────────────────────────────────────
Balance                    +137,60 €              +184,90 €        −47,30 €
```

Encima, en grande, la frase: **"Vas 47,30 € por encima del mes pasado."**
Rojo si gasta más, verde si gasta menos.

### 2. Ritmo y proyección

> Al ritmo actual acabas el mes en **−80 €**.
> Te quedan **10 días** y **137,60 €**: puedes gastar **13,76 €/día**.

### 3. Saldo disponible de verdad

Saldo total de todas las cuentas **menos los fijos del periodo que todavía no han salido**.
Es el único número que responde a "¿cuánto puedo gastar sin romper nada?".

### 4. Gastos fijos: pagados y pendientes

Lista con marca de verificación. `✓ Alquiler 650 €` · `✓ Móvil 12 €` · `○ Luz ~150 €`.
Deja ver de un vistazo qué falta por salir este mes.

### 5. Categorías: este mes contra la media de los 3 anteriores

Más útil que un gráfico de tarta, porque señala **qué** rompió el mes:

```
Comida fuera     185 €   media 92 €    +101 %  ▲▲
Supermercado     310 €   media 325 €     −5 %
Veterinario      340 €   media 25 €    +1260 % ▲▲▲
```

### 6. Ahorro mensual, últimos 12 meses

Gráfico de barras de `ingresos − gastos` por mes. Responde a "¿estoy mejorando?".
Barras negativas en rojo.

### 7. Movimientos inusuales del periodo

Salida de `AnomalyDetector`. Máximo 5, para que signifique algo.

### 8. Evolución del saldo dentro del periodo

Línea del saldo día a día, con la línea del mes anterior superpuesta en gris.
Se ve al instante en qué día se torció el mes.

---

## 6. Pantallas

| Ruta | Contenido |
|---|---|
| `/login` | Supabase Auth: email + contraseña y enlace mágico. Nada más. |
| `/` | **Dashboard.** Bloques 1, 2, 3, 4 de §5 y los 5 últimos movimientos. Botón flotante de añadir. |
| `/movimientos` | Lista paginada con filtros (rango, categoría, cuenta, texto). Editar y borrar en línea. |
| `/fijos` | Alta y gestión de `recurring_rules`. Vista previa de los próximos 3 disparos al crear. |
| `/categorias` | CRUD, con color, icono y naturaleza (fija/variable). |
| `/cuentas` | CRUD, saldo inicial, archivar. |
| `/analisis` | Bloques 5, 6, 7, 8 de §5. Selector de periodo. |
| `/importar` | Importación CSV. Ver §7. |
| `/ajustes` | Nombre, `month_start_day`, zona horaria, hora del recordatorio, exportar todo a CSV. |

### Quick Add — la pantalla más importante de la app

Es la que decide si el proyecto vive o muere. Requisitos:

1. Se abre desde **cualquier** pantalla: botón flotante en móvil, tecla `N` en escritorio.
2. El foco entra directo en el importe, con `inputmode="decimal"` para que en el móvil salga
   el teclado numérico sin que haya que tocar nada.
3. Gasto/Ingreso: un interruptor de dos posiciones, **por defecto gasto** (es el 90% de los
   casos).
4. Categoría: fila de chips con las **6 más usadas por el usuario en los últimos 30 días**,
   ordenadas por frecuencia. Buscador solo si ninguna sirve.
5. Fecha: por defecto **hoy**, con accesos rápidos a "ayer" y "anteayer". No abrir un
   calendario salvo que se pida.
6. Cuenta: por defecto la última usada.
7. Descripción: **opcional**. Nunca bloquear el guardado por falta de descripción.
8. Guardar con `Enter`. Confirmación breve tipo toast, **sin sacar al usuario de donde estaba**.

Objetivo medible: apuntar un gasto normal = escribir el importe, tocar un chip, `Enter`.

---

## 7. Importación CSV desde Wallet

El usuario ya tiene la app **Wallet** sincronizada con sus bancos. En lugar de integrar
APIs bancarias (descartado en §1), se aprovecha su exportación CSV. Es el 90% del valor con
el 5% del trabajo.

**Flujo:**

1. Subida del archivo (arrastrar o seleccionar).
2. Parseo con `papaparse`. Autodetección de delimitador (`,` o `;` — los CSV españoles
   suelen usar `;`) y de codificación (probar UTF-8 y caer a `windows-1252` si aparecen
   caracteres inválidos; los exportadores españoles generan Latin-1 con frecuencia).
3. **Mapeo de columnas en pantalla**: el usuario asocia cada columna del CSV a un campo
   (fecha, importe, descripción, categoría, cuenta). El mapeo se guarda en `localStorage`
   para no repetirlo en la siguiente importación.
4. Normalización de importes: aceptar `1.234,56`, `1,234.56`, `-45,20`, `(45,20)`.
   El **signo determina la dirección** si no hay columna específica.
5. Normalización de fechas: probar `dd/MM/yyyy`, `yyyy-MM-dd`, `dd-MM-yyyy`.
6. **Detección de duplicados** mediante huella:
   `sha256(occurred_on + '|' + amount_cents + '|' + normalize(description))`
   donde `normalize` pasa a minúsculas, recorta espacios y colapsa espacios múltiples.
   Se guarda en `transactions.import_fingerprint` con índice único por usuario, de forma
   que importar el mismo archivo dos veces no duplica nada.
7. **Vista previa antes de confirmar**: N filas nuevas, M duplicados omitidos, K con
   errores. Poder desmarcar filas concretas.
8. Las categorías del CSV que no existan se ofrecen para crear en bloque.

---

## 8. Que no se le olvide que existe

El segundo motivo por el que fracasaron los Excel. Sin esto, la app dura tres semanas.

- **PWA instalable**: `manifest.json`, iconos, service worker. Que se pueda poner en la
  pantalla de inicio del móvil y abra como una app.
- **Recordatorio diario** a la hora configurada en `profile.reminder_hour`, vía Web Push,
  solo si ese día no se ha registrado nada. Texto útil, no genérico: *"Llevas 310 € este
  mes, 40 € menos que el mes pasado a estas alturas."*
- **Racha de días registrando.** Funciona. Mostrarla en el dashboard.
- **Resumen de cierre de periodo**: al entrar el primer día del periodo nuevo, una pantalla
  con el balance del mes que acaba de cerrar y la comparación con el anterior.
- **Nunca una pantalla vacía.** Sin datos todavía, el dashboard enseña un estado inicial que
  explica qué hacer y ofrece cargar datos de ejemplo o importar un CSV.

---

## 9. Tests obligatorios

Solo la capa de dominio. No hace falta cobertura de UI en v1.

**`Money`**
- `fromInput` con `"12,50"`, `"12.50"`, `"1.234,56"`, `"0"`, `""`, `"abc"`.
- `0.1 + 0.2` en euros da exactamente `0,30 €`.
- `multiply` redondea a céntimo correctamente, también con negativos.

**`BudgetPeriod`**
- `month_start_day = 1` produce meses naturales.
- `month_start_day = 25`, referencia 10 de marzo → periodo 25 feb – 24 mar, día 14.
- Periodo que cruza fin de año (25 dic – 24 ene).
- Año bisiesto: febrero de 2028.
- `equivalentWindowInPrevious` comparando un mes de 31 días con uno de 28.
- `elapsedDays` de un periodo ya cerrado devuelve `totalDays`, no más.

**`RecurrenceExpander`**
- `day_of_month = 31` en un mes de 30 días → día 30.
- `day_of_month = 31` en febrero → día 28, y 29 en bisiesto.
- Generar dos veces el mismo día no duplica.
- Regla con `end_date` pasada no genera nada.

**`PeriodComparison`**
- Las transferencias no alteran ingresos ni gastos.
- Periodo anterior con gasto cero → `expenseDeltaPercent` es `null`, y la UI no muestra
  `Infinity %`.

**RLS (integración)**
- El usuario B no ve ninguna fila del usuario A en las siete tablas.

---

## 10. Plan de desarrollo por fases

Pensado para ir pasándoselo al modelo por trozos. **No pedirle todo de golpe**: pierde
detalles y empieza a inventarse cosas.

| Fase | Entregable | Hecho cuando |
|---|---|---|
| **1** | Proyecto Next.js + Tailwind + Supabase. Migraciones SQL de §3 con RLS. | `supabase db push` funciona y las políticas están activas. |
| **2** | Auth: login, registro, logout, rutas protegidas, creación de `profile` al registrarse. | Se puede entrar y salir. |
| **3** | Capa `lib/domain/` completa (§4) **con sus tests**. Sin UI. | `vitest` en verde, incluidos todos los casos de §9. |
| **4** | CRUD de cuentas y categorías. Semillas de categorías por defecto en español. | Se pueden crear y editar. |
| **5** | **Quick Add** y lista de movimientos. | Apuntar un gasto son 3 acciones. |
| **6** | Reglas recurrentes + generación perezosa al cargar el dashboard. | Los fijos aparecen solos y no se duplican. |
| **7** | Dashboard: bloques 1–4 de §5. | La comparativa con el mes anterior sale correcta. |
| **8** | `/analisis`: bloques 5–8 con Recharts. | Las gráficas se leen bien en móvil. |
| **9** | Importación CSV (§7). | Importar dos veces el mismo archivo no duplica nada. |
| **10** | PWA, recordatorios, racha, resumen de cierre (§8). | Se instala en el móvil y notifica. |
| **11** | Pulido: estados de carga, estados vacíos, errores, accesibilidad, modo oscuro. | Se puede enseñar en el portfolio. |

---

## 11. Prompt inicial para el modelo que vaya a programar

> Vas a implementar una aplicación web llamada **FinanX** siguiendo la especificación que te
> paso. Léela entera antes de escribir una sola línea.
>
> Reglas innegociables:
>
> 1. **El dinero se maneja siempre como enteros de céntimos.** Nunca `float` para importes.
> 2. **`src/lib/domain/` es TypeScript puro**: no importa Supabase, ni Next.js, ni React.
> 3. **RLS activado en todas las tablas** desde la primera migración.
> 4. **Las transferencias entre cuentas propias no son ingreso ni gasto** y no entran en
>    ningún total de gasto.
> 5. La aritmética de fechas usa `date-fns`. `day_of_month = 31` en un mes de 30 días se
>    recorta al día 30, nunca desborda al mes siguiente.
> 6. "Hoy" se calcula en la zona horaria del perfil, no en UTC.
>
> Vamos a ir por fases, en el orden de la tabla del apartado 10. **Empieza solo por la
> fase 1** y no continúes hasta que yo te lo diga. Al terminar cada fase, dime qué archivos
> has creado y qué tendría que probar yo para verificar que funciona.

---

## 12. Detalles que se suelen hacer mal

Lista de comprobación para revisar lo que salga:

- [ ] Importes en `float` en algún punto de la cadena. **Buscar `parseFloat` y `Number()`
      aplicados a dinero.**
- [ ] Transferencias contadas como gasto, inflando los totales.
- [ ] `new Date(year, month, 31)` desbordando al mes siguiente.
- [ ] Fechas desplazadas un día por usar UTC en vez de la zona del usuario.
- [ ] RLS olvidado en alguna tabla, sobre todo en las añadidas al final.
- [ ] Traer todos los movimientos del historial al cliente para calcular el dashboard.
      **Agregar en la consulta SQL**, no en JavaScript.
- [ ] División por cero en los porcentajes cuando el mes anterior fue 0 → `Infinity %` en
      pantalla.
- [ ] Gráficas que se desbordan en móvil o con las etiquetas del eje superpuestas.
- [ ] Borrar una categoría y dejar movimientos huérfanos que desaparecen de los totales
      (por eso es `on delete set null` y no `cascade`).
- [ ] Quick Add que exige descripción o categoría para guardar.
- [ ] Sin estados vacíos: pantalla en blanco la primera vez que se entra.
