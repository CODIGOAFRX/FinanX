# FinanX — Anexo A: Conexión bancaria en solo lectura

**Complemento de `ESPECIFICACION.md`.** Versión 1.0 · Septiembre 2026

Este anexo sustituye al apartado «Fuera de la v1 → Conexión directa a APIs bancarias» del
documento principal. Se implementa como **Fase 12**, después de que las fases 1-11 estén
terminadas y funcionando.

> **No empezar esta fase antes de que la importación CSV (Fase 9) funcione.** La conexión
> bancaria no la sustituye: la complementa. El CSV sigue siendo obligatorio.

---

## 0. Por qué esto es posible sin licencia

Para hablar directamente con la API PSD2 de un banco hace falta ser **AISP** autorizado por
el Banco de España, con certificado **eIDAS QWAC** (5.000-15.000 €/año) y seguro de
responsabilidad civil. Inviable para un proyecto personal.

La solución es usar un **agregador que ya tiene la licencia**. El agregador es el AISP; el
proyecto es su usuario. El banco ve al agregador, nunca a esta aplicación. FinanX **no
necesita licencia, ni empresa, ni certificado, ni que el banco apruebe nada**.

### Decisión: Enable Banking, modo «Restricted Production»

| Opción | Estado | Motivo |
|---|---|---|
| **Enable Banking (restricted)** | ✅ **Elegida** | Vinculas tus propias cuentas y la app se activa. Sin contrato, sin KYB, sin eIDAS propio, sin coste. |
| GoCardless Bank Account Data (ex-Nordigen) | ❌ Descartada | **Cerró el registro de cuentas nuevas en julio de 2025.** Era la opción gratuita clásica; ya no admite altas. |
| Tink / TrueLayer / Salt Edge / Plaid | ❌ Descartadas | Producción solo tras proceso comercial, contrato y KYB. |
| PSD2 directo contra el banco | ❌ Descartada | Requiere licencia AISP + eIDAS. |

> ⚠️ **Atención al implementar:** los tutoriales anteriores a mediados de 2025 recomiendan
> Nordigen/GoCardless. **No sirven.** Si el código propuesto importa `nordigen-node` o
> apunta a `ob.nordigen.com` / `bankaccountdata.gocardless.com`, está mal: descartarlo.

### Límite que hay que asumir

En modo restringido **solo se pueden leer las cuentas que el propio titular ha vinculado a
mano**. Para una app de uso personal eso no es una limitación, es el caso de uso completo.
En el momento en que otra persona real quiera usarla, hace falta contrato y KYB con Enable
Banking.

Ese modo restringido existe «hasta que se firme un acuerdo»: es una cortesía del proveedor,
no un derecho adquirido. **Por eso la importación CSV se queda en el proyecto de forma
permanente**, como red de seguridad.

---

## 1. Pasos manuales previos (los hace la persona, no el código)

Antes de escribir una línea, hay que tener esto:

1. Crear cuenta en `enablebanking.com`.
2. Generar un par de claves RSA:
   ```bash
   openssl genrsa -out finanx_private.pem 2048
   openssl rsa -in finanx_private.pem -pubout -out finanx_public.pem
   ```
3. Registrar una aplicación en el panel:
   - Entorno: **sandbox** primero, para desarrollo.
   - Subir `finanx_public.pem`.
   - Anotar el **Application ID** (UUID).
   - Configurar el `redirect_url` (p. ej. `http://localhost:3000/api/bank/callback`
     en desarrollo y la URL de producción después).
4. Comprobar en la lista viva de ASPSPs que el banco concreto está soportado:
   `GET /aspsps?country=ES`, o la lista pública de Enable Banking.
   - Los siete grandes (CaixaBank, BBVA, Santander, Sabadell, Bankinter, Kutxabank,
     Unicaja) están confirmados en su documentación.
   - **Cajamar no aparece listado explícitamente.** Va sobre la plataforma Redsys, que sí
     está soportada, por lo que es probable que funcione — pero **hay que verificarlo antes
     de construir nada encima.**
5. Cuando el sandbox funcione, registrar una segunda aplicación en **producción** y
   activarla con el botón **«Activate by linking accounts»**, autenticándose en el banco
   real. La aplicación pasa de `Inactive` a activa en modo restringido.

---

## 2. Variables de entorno

```env
ENABLE_BANKING_APP_ID=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
ENABLE_BANKING_PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n...\n-----END RSA PRIVATE KEY-----"
ENABLE_BANKING_BASE_URL=https://api.enablebanking.com
ENABLE_BANKING_REDIRECT_URL=http://localhost:3000/api/bank/callback
# Clave AES-256-GCM (32 bytes en base64) para cifrar tokens en la base de datos
BANK_TOKEN_ENCRYPTION_KEY=...
```

> 🔒 **Todas son variables de servidor.** Ninguna lleva el prefijo `NEXT_PUBLIC_`. Si la
> clave privada acaba en el bundle del navegador, cualquiera puede firmar peticiones
> suplantando a la aplicación.

---

## 3. Cambios en el modelo de datos

```sql
-- ─────────────────────────────────────────────
-- BANK CONNECTIONS
-- ─────────────────────────────────────────────
create type bank_connection_status as enum ('active','expiring','expired','revoked','error');

create table bank_connections (
  id                   uuid primary key default gen_random_uuid(),
  user_id              uuid not null references auth.users(id) on delete cascade,
  provider             text not null default 'enablebanking',
  aspsp_name           text not null,
  aspsp_country        char(2) not null default 'ES',
  -- Identificador de sesión devuelto por el agregador
  external_session_id  text not null,
  -- Token de acceso CIFRADO. Nunca en claro. Nunca credenciales del banco.
  access_token_encrypted text,
  consent_expires_at   timestamptz not null,
  last_synced_at       timestamptz,
  last_sync_error      text,
  status               bank_connection_status not null default 'active',
  created_at           timestamptz not null default now(),
  unique (user_id, external_session_id)
);
create index on bank_connections (user_id, status);

-- ─────────────────────────────────────────────
-- BANK ACCOUNT LINKS  (cuenta del banco ↔ cuenta de FinanX)
-- ─────────────────────────────────────────────
create table bank_account_links (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references auth.users(id) on delete cascade,
  connection_id      uuid not null references bank_connections(id) on delete cascade,
  account_id         uuid not null references accounts(id) on delete cascade,
  external_account_id text not null,
  iban_masked        text,
  is_sync_enabled    boolean not null default true,
  created_at         timestamptz not null default now(),
  unique (user_id, external_account_id)
);

-- ─────────────────────────────────────────────
-- REGLAS DE CATEGORIZACIÓN AUTOMÁTICA
-- ─────────────────────────────────────────────
-- Sin esto, 200 movimientos importados caen sin categoría y la app se vuelve
-- exactamente el coñazo que el Excel era. Es obligatorio, no opcional.
create table categorization_rules (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  -- Texto a buscar en la descripción, en minúsculas y sin acentos
  match_text  text not null,
  match_type  text not null default 'contains' check (match_type in ('contains','starts_with','exact')),
  category_id uuid not null references categories(id) on delete cascade,
  -- Mayor prioridad gana cuando varias reglas encajan
  priority    smallint not null default 0,
  created_at  timestamptz not null default now()
);
create index on categorization_rules (user_id, priority desc);

-- ─────────────────────────────────────────────
-- CAMBIOS EN TRANSACTIONS
-- ─────────────────────────────────────────────
alter table transactions
  add column external_id       text,
  add column source            text not null default 'manual'
      check (source in ('manual','csv','bank')),
  add column bank_status       text
      check (bank_status in ('booked','pending')),
  add column connection_id     uuid references bank_connections(id) on delete set null,
  add column needs_review      boolean not null default false;

create unique index on transactions (user_id, external_id)
  where external_id is not null;
create index on transactions (user_id, needs_review) where needs_review;
```

**RLS obligatorio en las tres tablas nuevas**, con la misma política `auth.uid() = user_id`
que el resto. Es el fallo más fácil de cometer al añadir tablas al final del proyecto.

---

## 4. Autenticación con Enable Banking

Cada petición lleva una cabecera `Authorization: Bearer <JWT>` firmada con **RS256**.

**Cabecera del JWT:**
```json
{
  "typ": "JWT",
  "alg": "RS256",
  "kid": "<ENABLE_BANKING_APP_ID>"
}
```

**Cuerpo:**
```json
{
  "iss": "enablebanking.com",
  "aud": "api.enablebanking.com",
  "iat": 1758300000,
  "exp": 1758303600
}
```

Se firma con la clave privada RSA. El JWT es de vida corta (una hora es razonable) y
**se genera al vuelo en cada llamada o se cachea en memoria del servidor**. Nunca se
guarda en base de datos ni viaja al navegador.

```ts
// src/lib/services/bank/EnableBankingClient.ts
class EnableBankingClient {
  private signJwt(): string;                       // RS256, kid = appId
  private request<T>(method: string, path: string, body?: unknown): Promise<T>;

  listAspsps(country: string): Promise<Aspsp[]>;
  startAuthorization(params: {
    aspspName: string;
    aspspCountry: string;
    redirectUrl: string;
    state: string;
    validUntil: Date;
  }): Promise<{ url: string; authorizationId: string }>;
  createSession(code: string): Promise<BankSession>;
  getSession(sessionId: string): Promise<BankSession>;
  revokeSession(sessionId: string): Promise<void>;
  getBalances(accountId: string): Promise<BankBalance[]>;
  getTransactions(accountId: string, opts: {
    dateFrom: Date;
    dateTo?: Date;
    continuationKey?: string;
  }): Promise<{ transactions: BankTransaction[]; continuationKey?: string }>;
}
```

### Endpoints

| Método | Ruta | Uso |
|---|---|---|
| `GET` | `/aspsps?country=ES` | Lista de bancos soportados |
| `GET` | `/application` | Datos de la aplicación registrada |
| `POST` | `/auth` | Inicia autorización; devuelve la URL de redirección al banco |
| `POST` | `/sessions` | Completa con el `code`; devuelve `session_id` y cuentas |
| `GET` | `/sessions/{session_id}` | Estado de la sesión |
| `DELETE` | `/sessions/{session_id}` | Revoca el consentimiento |
| `GET` | `/accounts/{id}/details` | Datos de la cuenta |
| `GET` | `/accounts/{id}/balances` | Saldos |
| `GET` | `/accounts/{id}/transactions` | Movimientos, con filtro de fechas y paginación |

> Verificar nombres exactos de campos contra la documentación viva antes de mapear:
> `enablebanking.com/docs/api/reference/`. Los endpoints son estables; los nombres de
> algunos campos del cuerpo pueden variar.

---

## 5. Flujo de vinculación

```
Usuario                  FinanX (servidor)           Enable Banking        Banco
  │                            │                           │                 │
  │ 1. Elige banco             │                           │                 │
  ├───────────────────────────►│                           │                 │
  │                            │ 2. POST /auth             │                 │
  │                            ├──────────────────────────►│                 │
  │                            │◄──────── url + state ─────┤                 │
  │ 3. Redirección al banco    │                           │                 │
  │◄───────────────────────────┤                           │                 │
  │                                                                          │
  │ 4. Login + SCA en la web del banco                                       │
  ├─────────────────────────────────────────────────────────────────────────►│
  │                                                                          │
  │ 5. Vuelve a /api/bank/callback?code=…&state=…                            │
  ├───────────────────────────►│                           │                 │
  │                            │ 6. POST /sessions {code}  │                 │
  │                            ├──────────────────────────►│                 │
  │                            │◄── session_id + accounts ─┤                 │
  │                            │                           │                 │
  │                            │ 7. Guarda bank_connection │                 │
  │ 8. Pantalla de mapeo de cuentas                        │                 │
  │◄───────────────────────────┤                           │                 │
```

**Sobre el `state`:** generar un valor aleatorio criptográfico, guardarlo en una cookie
`httpOnly` y **verificarlo en el callback** antes de canjear el `code`. Sin esa
comprobación el callback es vulnerable a CSRF.

**Todo esto ocurre en el servidor.** El navegador solo ve dos redirecciones.

---

## 6. Sincronización

```ts
class BankSyncService {
  async syncConnection(connectionId: string): Promise<SyncResult>;
  async syncAll(userId: string): Promise<SyncResult[]>;
}

interface SyncResult {
  imported: number;
  duplicatesSkipped: number;
  pendingSkipped: number;
  needsReview: number;
  errors: string[];
}
```

### Reglas de sincronización

**1. Ventana de descarga, no «desde la última vez».**
Pedir siempre desde `last_synced_at − 7 días` hasta hoy. Los bancos contabilizan
movimientos con retraso: una compra del viernes puede aparecer el martes. Sincronizar solo
desde la última fecha se salta esos movimientos **para siempre**.

**2. `booked` frente a `pending` — el bug clásico.**
La API devuelve movimientos contabilizados (`booked`) y pendientes (`pending`). Los
pendientes **cambian de importe, cambian de identificador o desaparecen**.

> **Regla: en la v1 se importan únicamente los `booked`.** Los `pending` se cuentan en
> `pendingSkipped` y no se guardan. Importarlos genera duplicados en cuanto se consolidan
> con otro id, y ese duplicado destruye la confianza del usuario en los totales.

**3. Deduplicación en dos niveles.**
- Si el banco da identificador estable → `transactions.external_id`, con índice único.
- Si no lo da (pasa, y con frecuencia) → reutilizar la huella `import_fingerprint` ya
  definida en la especificación principal:
  `sha256(occurred_on + '|' + amount_cents + '|' + normalize(description))`.

Esto hace además que un movimiento metido antes por CSV y traído después por API
**no se duplique**. El mecanismo ya existe; aquí solo se reutiliza.

**4. El signo no se deduce del importe.**
La API devuelve el importe y un indicador `credit_debit_indicator` (`CRDT` / `DBIT`).
Mapear `CRDT → income` y `DBIT → expense`. **No** inferir la dirección del signo del
número: no todos los bancos lo devuelven con signo.

**5. Solo EUR en la v1.**
Si `currency !== 'EUR'`, no importar y sumar al contador de errores con un aviso claro.

**6. Límite de frecuencia.**
Sincronización manual desde un botón, más una automática al abrir el dashboard **como
máximo una vez por hora**. Los bancos aplican límites de peticiones y pueden bloquear.

**7. Categorización automática obligatoria.**
Cada movimiento importado pasa por `categorization_rules` ordenadas por `priority`. Si
ninguna encaja → `needs_review = true`.
El dashboard muestra una bandeja: *«12 movimientos sin categorizar»*. Al asignar categoría
a uno, ofrecer **«Aplicar siempre a los que contengan MERCADONA»**, que crea la regla.
Con dos semanas de uso, casi todo se categoriza solo.

---

## 7. La caducidad del consentimiento es una pantalla, no un error

La normativa obliga a repetir la autenticación fuerte (SCA) de forma periódica: eran 90
días y la reforma del RTS lo amplió a **180**. **La conexión se va a caer cada pocos meses,
siempre, y eso es lo normal.** Casi todas las apps de este tipo lo tratan como un fallo, y
es la principal razón por la que sus usuarios las abandonan.

Implementación:

| Estado | Condición | Comportamiento |
|---|---|---|
| `active` | Faltan más de 14 días | Sin avisos. |
| `expiring` | Faltan 14 días o menos | Aviso discreto en el dashboard: *«La conexión con Cajamar caduca en 6 días»* + botón **Renovar**. |
| `expired` | `consent_expires_at` pasado | Banner persistente. Los datos ya importados **siguen ahí**, no se borran. Botón **Reconectar**. |
| `revoked` | El usuario la revocó | Igual que `expired`, sin urgencia. |
| `error` | Fallo de sincronización | Mostrar `last_sync_error` en lenguaje humano y ofrecer reintento. |

**Renovar es repetir el flujo del apartado 5.** Al completarlo, se actualiza la fila de
`bank_connections` existente — no se crea otra, o aparecerá la misma cuenta duplicada.

**Nunca borrar movimientos porque caduque el consentimiento.** Son datos del usuario.

---

## 8. Seguridad

Reglas innegociables:

1. **Jamás pedir ni almacenar las credenciales del banco.** La autenticación ocurre en la
   web del propio banco. Si en algún punto aparece un formulario que pide usuario y
   contraseña del banco, está mal y hay que borrarlo.
2. **La clave privada RSA solo en el servidor.** Nunca `NEXT_PUBLIC_`, nunca en base de
   datos, nunca en el repositorio. Añadir `*.pem` a `.gitignore`.
3. **Tokens cifrados en reposo** con AES-256-GCM usando `BANK_TOKEN_ENCRYPTION_KEY`.
4. **Ninguna llamada a Enable Banking desde el navegador.** Todas desde Route Handlers o
   Server Actions.
5. **No registrar tokens ni IBAN completos en los logs.** El IBAN se guarda enmascarado
   (`ES•• •••• •••• •••• 1234`).
6. **Verificar el `state` en el callback** antes de canjear el `code`.
7. **RLS activo en las tres tablas nuevas.**

---

## 9. Particularidades de España

**Redsys y la sesión única.** La mayoría de bancos españoles medianos y cooperativos —muy
probablemente Cajamar— no tienen API propia: van sobre la plataforma **Redsys**. Redsys
permite **una única sesión de autenticación activa por usuario y por TPP**: cada nueva
autenticación invalida el token anterior. Consecuencias prácticas:

- No vincular dos veces el mismo banco «por probar»: se rompe la conexión anterior.
- Al renovar, actualizar la fila existente en lugar de crear una nueva.
- Si aparecen errores de token inválido sin causa aparente, sospechar de esto antes que
  del código.

**Histórico limitado.** Lo habitual es obtener unos **90 días** de movimientos sin SCA
adicional. Para cargar el histórico anterior, usar la importación CSV. Al vincular por
primera vez, avisar: *«Se importarán los últimos 90 días. Para el histórico anterior,
importa un CSV.»*

**Métodos de SCA distintos por banco.** CaixaBank permite salto automático a su app; otros
no. No dar por hecho un flujo concreto: redirigir y esperar el retorno.

---

## 10. Pantallas nuevas

| Ruta | Contenido |
|---|---|
| `/ajustes/bancos` | Conexiones existentes con su estado y fecha de caducidad. Botones de sincronizar, renovar y desconectar. |
| `/ajustes/bancos/nuevo` | Buscador de banco sobre `GET /aspsps?country=ES`. |
| `/api/bank/callback` | Route Handler: valida `state`, canjea `code`, crea la conexión, redirige al mapeo. |
| `/ajustes/bancos/[id]/cuentas` | Mapeo: cada cuenta del banco se asocia a una cuenta de FinanX o se crea una nueva. |
| `/revisar` | Bandeja de movimientos con `needs_review = true`. Asignar categoría y, opcionalmente, crear regla. |

---

## 11. Tests

- `EnableBankingClient.signJwt()` produce un JWT con `alg: RS256` y el `kid` correcto,
  verificable con la clave pública.
- Deduplicación: importar el mismo lote dos veces → cero movimientos nuevos.
- Deduplicación cruzada: movimiento cargado por CSV y luego por API → no se duplica.
- Los `pending` no se guardan y se cuentan en `pendingSkipped`.
- `CRDT` → `income`, `DBIT` → `expense`, con importes siempre positivos en base de datos.
- La ventana de sincronización empieza en `last_synced_at − 7 días`.
- Un movimiento retro-contabilizado dentro de esos 7 días se captura.
- Transición de estados de la conexión: `active → expiring → expired` según
  `consent_expires_at`.
- Al renovar, se actualiza la conexión existente y no se crea una segunda.
- Las reglas de categorización se aplican por `priority` descendente.
- RLS: el usuario B no ve conexiones, enlaces ni reglas del usuario A.
- Callback con `state` inválido → rechazado, sin canjear el `code`.

---

## 12. Prompt para el modelo

> Vas a implementar la **Fase 12** de FinanX: conexión bancaria en solo lectura, siguiendo
> el documento `ANEXO-A-CONEXION-BANCARIA.md`. Las fases 1-11 ya están hechas.
>
> Reglas innegociables:
>
> 1. El proveedor es **Enable Banking**. **No** uses Nordigen ni GoCardless Bank Account
>    Data: cerraron el registro en julio de 2025. Si tu información dice lo contrario,
>    está desactualizada.
> 2. **Nunca** pidas ni guardes credenciales del banco. La autenticación ocurre en la web
>    del banco vía redirección.
> 3. Todas las llamadas al agregador son **server-side**. La clave privada RSA nunca sale
>    del servidor ni lleva prefijo `NEXT_PUBLIC_`.
> 4. **Solo se importan movimientos `booked`.** Los `pending` se omiten.
> 5. La dirección del movimiento sale de `credit_debit_indicator` (`CRDT`/`DBIT`), nunca
>    del signo del importe.
> 6. La ventana de sincronización empieza en `last_synced_at − 7 días`, no en
>    `last_synced_at`.
> 7. La caducidad del consentimiento es un **estado de la interfaz**, no una excepción.
>    Al renovar se actualiza la conexión existente.
> 8. **RLS activado** en `bank_connections`, `bank_account_links` y
>    `categorization_rules`.
> 9. La importación CSV existente **no se toca ni se elimina**.
>
> Empieza por las migraciones SQL del apartado 3 y por `EnableBankingClient` con sus tests,
> usando el sandbox. No pases al flujo de vinculación hasta que eso funcione. Al terminar,
> dime qué archivos has creado y cómo verificarlo.

---

## 13. Errores típicos a revisar

- [ ] Se ha usado Nordigen / GoCardless en lugar de Enable Banking.
- [ ] La clave privada acaba en el bundle del cliente (buscar `NEXT_PUBLIC_`).
- [ ] Algún formulario pide usuario y contraseña del banco.
- [ ] Se importan los `pending` y aparecen duplicados al consolidarse.
- [ ] La dirección se deduce del signo del importe en lugar de `credit_debit_indicator`.
- [ ] La sincronización arranca en `last_synced_at` y se pierden los movimientos
      contabilizados con retraso.
- [ ] Renovar el consentimiento crea una conexión nueva y duplica las cuentas.
- [ ] Al caducar el consentimiento se borran movimientos ya importados.
- [ ] RLS olvidado en las tablas nuevas.
- [ ] El `state` del OAuth no se verifica en el callback.
- [ ] IBAN completo o tokens en los logs.
- [ ] Sin bandeja de revisión: cientos de movimientos sin categoría y la app deja de
      servir para nada.
- [ ] Se descarga todo el histórico en cada sincronización en vez de la ventana.
- [ ] Los `.pem` no están en `.gitignore`.
