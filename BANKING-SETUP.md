# Conexión bancaria · Enable Banking

La integración de solo lectura está implementada para Cloudflare Workers + D1. **No está activada con un banco real ni se ha probado en el sandbox remoto:** faltan una aplicación del proveedor y sus claves. La demo y el CSV siguen funcionando sin esos requisitos.

## Activación del sandbox

1. Registra una cuenta en [Enable Banking](https://enablebanking.com/sign-in/).
2. Registra una aplicación **SANDBOX** en su panel. Puedes generar la clave en el propio navegador y descargarla. Nunca la subas al repositorio ni la pegues en un chat.
3. Autoriza este retorno exacto para probar el despliegue:

   `https://pedrogomez.dev/proyecto/FinanX/api/bank/callback`

   Para desarrollo local, registra también `http://127.0.0.1:8787/api/bank/callback`.
4. En FinanX, inicia sesión en tu cuenta privada. En **Bancos conectados → Datos para activar mi acceso personal**, copia tu identificador de usuario. El correo no se utiliza como permiso, porque FinanX todavía no lo verifica.
5. Ejecuta localmente, con los valores reales:

   ```powershell
   node scripts/configure-banking.mjs --app-id UUID-DE-ENABLE-BANKING --private-key C:/ruta/aplicacion.pem --user-id UUID-DE-TU-USUARIO --environment SANDBOX
   ```

   El script verifica la clave RSA, genera una clave AES de 32 bytes si no existe y sube los secretos mediante stdin a Wrangler. No imprime su contenido. La clave AES se conserva en `.bank-secrets/encryption.key`, excluida de Git. **Conserva esa clave:** cambiarla impide descifrar sesiones anteriores y reconocer las huellas de las cuentas. Si ya existe una configuración remota, usa su misma clave con `--encryption-key-file`.
6. Abre **Bancos conectados → Conectar banco**. La lista se consulta al proveedor para ES y para cuentas personales; no se inventa ni se mantiene una lista fija de bancos.
7. Autoriza el banco de prueba, vuelve a FinanX, asocia sus cuentas y sincroniza. No introduzcas credenciales reales en un banco sandbox.

Para ejecutar todo localmente, copia `.dev.vars.example` a `.dev.vars` y rellénalo localmente. Aplica migraciones con `npx wrangler d1 migrations apply finanx-db --local`, compila y arranca `npm run worker:dev`.

## Paso a cuentas reales

Registra una segunda aplicación **PRODUCTION**, configura el mismo retorno y sigue [Activate by linking accounts](https://enablebanking.com/docs/api/linked-accounts). Ese modo permite acceder a las cuentas propias vinculadas al proveedor; no habilita la conexión bancaria para visitantes de la demo. Mantén `BANK_ALLOWED_USER_IDS` limitado al identificador del titular. Para uso público o de terceros, revisa las condiciones y el proceso del proveedor.

Vuelve a ejecutar el script con la aplicación de producción, su clave RSA y `--environment PRODUCTION`, conservando la clave AES. Después renueva las conexiones: las sesiones sandbox no son sesiones de producción. No se borran movimientos anteriores automáticamente; usa un espacio privado distinto para las pruebas si quieres mantener separado el historial real.

La documentación del proveedor incluye una [guía de Cajamar](https://tilisy.enablebanking.com/guides/ES/Cajamar%20Caja%20Rural/), pero la disponibilidad concreta para tu aplicación y tipo de cuenta debe confirmarse con el listado vivo. No se ha comprobado todavía con credenciales de Enable Banking.

## Qué está implementado

- JWT RS256 con duración de una hora; claves PKCS8 y PKCS1, solo en servidor.
- Origen del proveedor fijo: `https://api.enablebanking.com`. No se aceptan URLs de API introducidas por el cliente.
- Nonce de autorización aleatorio de un solo uso, cookie HttpOnly/Secure/SameSite=Lax y caducidad de diez minutos. Está vinculado a la sesión privada que inició el flujo; cerrar sesión invalida el retorno. La cookie de login sigue siendo SameSite=Strict.
- Sesión del proveedor cifrada con AES-256-GCM y datos autenticados ligados al usuario y conexión. No hay un access token ficticio en el modelo: la API usa `session_id` y JWT de aplicación.
- IBAN enmascarado y huella HMAC. Los identificadores transitorios de cuentas se actualizan al renovar utilizando su identidad estable.
- Conexiones, cuentas asociadas, reglas, renovación, desconexión y estados de caducidad. Si falla la revocación remota, se detiene la sincronización local y se ofrece reintentar.
- Descarga paginada completa antes de aplicar cambios. Ventana inicial de hasta 90 días y solapamiento de siete días desde la última sincronización.
- Solo movimientos `BOOK`; `PDNG` y otros estados no contabilizados se omiten. Dirección por `CRDT`/`DBIT`, exclusivamente EUR.
- Deduplicación por referencia estable, acotada a la cuenta. `transaction_id` no se usa como clave porque el proveedor indica que puede cambiar. Fallback por huella y cruce con los movimientos de CSV.
- Transferencias entre cuentas propias reconocidas por la contraparte y sus enlaces: no cuentan como ingreso ni gasto. Los dos lados se unen; casos con fechas de contabilización distintas se marcan para revisión. Si la contraparte no está asociada no se puede reconocer automáticamente como cuenta propia.
- Inicialización opcional del saldo con un saldo contabilizado (`ITBD` o `CLBD`), descontando el historial ya importado. Nunca se trata un saldo disponible como saldo contabilizado.
- Reglas por prioridad, sin distinguir acentos/mayúsculas, con bandeja de revisión. Al crear una regla se aplica también a pendientes coincidentes.
- Sincronización manual, separación mínima de un minuto entre intentos y consulta automática al abrir el panel como máximo una vez por hora. No hay sincronización bancaria desatendida por cron.
- Bloqueo temporal por usuario, revisión optimista y escritura atómica del snapshot con los metadatos de sincronización. Un fallo de paginación o un conflicto no guarda lotes parciales ni avanza la fecha de sincronización.

## Diferencias necesarias respecto al anexo

- D1 es SQLite: no admite RLS ni `auth.uid()`. Todas las operaciones usan el usuario de la sesión; la base tiene claves foráneas compuestas y las pruebas ejecutan las consultas reales contra SQLite con dos usuarios.
- Las transacciones financieras siguen en el snapshot existente. Las conexiones, enlaces y reglas tienen tablas propias. La migración no reconstruye ni borra datos previos.
- La validez del consentimiento se obtiene de cada banco y de la sesión, no se presupone siempre de 180 días.
- Ante movimientos en divisa no soportada o datos inválidos se detiene el lote sin avanzar la ventana, mostrando el motivo. Esto prioriza evitar un historial incompleto presentado como sincronizado.
- La exportación financiera JSON no contiene sesiones cifradas, claves ni el registro de reglas bancarias. Estos últimos se respaldan mediante D1; nunca restaures secretos desde una copia que entregue el navegador.

## Comprobaciones

```sh
npm test
npm run build
npm run test:e2e
```

Las pruebas usan respuestas simuladas del proveedor y SQLite real para ejecutar el SQL, además del navegador local. Cubren firma verificable, cifrado y propietario, CSV/API, transferencias, paginación, consentimiento, callback falso/repetido/tras logout, renovación sin duplicados, aislamiento entre usuarios y conflictos de guardado. **No sustituyen la prueba contra el sandbox real**, pendiente de credenciales.

Referencia consultada: [API oficial de Enable Banking](https://enablebanking.com/docs/api/reference/).
