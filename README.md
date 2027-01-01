# FinanX

Una aplicación de finanzas personales con la identidad editorial de Pedro Gómez: Georgia, Arial, blanco cálido, líneas finas y verde sobrio como acento funcional.

**Producción:** https://pedrogomez.dev/proyecto/FinanX

**Conexión bancaria:** integrada en modo de solo lectura mediante Enable Banking, pendiente de activar con la aplicación sandbox y sus claves. Instrucciones y límites en [BANKING-SETUP.md](BANKING-SETUP.md). Los visitantes de la demo no pueden conectar bancos.

La ficha de FinanX y su captura están añadidas en el portafolio local (`Desktop/portfolio/portfolio-react/index.html` y `case-finanx.png`). El despliegue del portafolio es independiente; esta tarea publica la aplicación FinanX en Workers.

## Lo que puedes hacer

- Explorar una demo sin registrarte. Los cambios usan `sessionStorage`; no se envían al servidor.
- Crear una cuenta privada e iniciar/cerrar sesión. El espacio privado empieza vacío y se almacena en Cloudflare D1.
- Registrar y editar ingresos, gastos y transferencias. Atajo `N`, foco en importe, descripción opcional.
- Crear categorías personalizadas desde «Por revisar» → «Categorizar» → «Crear categoría…». Se guardan en tu espacio y se pueden reutilizar en movimientos, presupuestos, recurrentes y reglas automáticas.
- Editar las reglas desde «Tus reglas de categoría»: concepto, coincidencia, categoría y prioridad. Puedes actualizar los movimientos existentes con una vista previa del número de cambios, respetando las otras reglas y las transferencias entre cuentas.
- Gestionar cuentas y saldos iniciales. Las transferencias no afectan a ingresos ni gastos.
- Consultar patrimonio, gasto por categoría, evolución acumulada y comparación al mismo día del periodo anterior.
- Cambiar el inicio del periodo al día de cobro (1–28).
- Definir presupuestos y objetivos de ahorro. Los objetivos asignan ahorro; no duplican el patrimonio.
- Registrar inversiones con coste y valoración manual, fecha de actualización y rentabilidad no realizada.
- Generar movimientos recurrentes mensuales al abrir la aplicación, sin duplicarlos. Días 29–31 se recortan al final del mes.
- Importar CSV de bancos o Wallet: delimitador automático, UTF-8 / Windows-1252, mapeo, vista previa, selección de filas y omisión de duplicados.
- Exportar movimientos a CSV y copias completas a JSON; restaurar una copia validada.
- Instalar el acceso como aplicación web. La API privada nunca se almacena en caché.

## Desarrollo

Requiere Node.js 24 y npm.

```sh
npm ci
npm run build
npx wrangler d1 migrations apply finanx-db --local
npm run worker:dev
```

Abre `http://127.0.0.1:8787`. Para HMR, ejecuta también `npm run dev`; Vite reenvía `/api` al Worker local. Las bases local y remota son independientes.

```sh
npm test
npx tsc -p tsconfig.worker.json
npm run test:e2e
```

Las pruebas E2E necesitan el Worker local en el puerto 8787. Crean cuentas de prueba **solo en la base local**. Incluyen separación de usuarios, conflicto de revisiones, rechazo de origen ajeno, salida de sesión, CSV duplicado, transferencias, demo y móvil.

## Despliegue

El despliegue es automático. Cada `push` a `main` ejecuta [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml), que instala dependencias, pasa las pruebas unitarias, compila (lo que incluye la comprobación de tipos de la aplicación y del Worker), aplica las migraciones pendientes de D1 sobre la base remota y publica el Worker. Si las pruebas o la compilación fallan, no se despliega nada.

También puede lanzarse a mano desde la pestaña **Actions** de GitHub con *Run workflow*.

### Secretos necesarios en GitHub

El flujo necesita dos secretos de repositorio (Settings → Secrets and variables → Actions):

| Secreto | Contenido |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Token de API de Cloudflare con permisos de edición de Workers, D1 y Workers Scripts |
| `CLOUDFLARE_ACCOUNT_ID` | Identificador de la cuenta de Cloudflare |

El token se crea en el panel de Cloudflare (My Profile → API Tokens → Create Token). La plantilla **Edit Cloudflare Workers** sirve como base; hay que añadirle el permiso *Account → D1 → Edit* para que se apliquen las migraciones.

Los secretos de la aplicación (Enable Banking, clave de cifrado de tokens) **no** se gestionan desde GitHub. Siguen instalándose directamente en el Worker con `scripts/configure-banking.mjs`, como describe [BANKING-SETUP.md](BANKING-SETUP.md), y nunca pasan por el repositorio ni por el flujo de integración continua.

### Despliegue manual

Sigue disponible como salida de emergencia, con la sesión de Wrangler iniciada en local:

```sh
npm run build
npx wrangler d1 migrations apply finanx-db --remote
npx wrangler deploy
```

## Arquitectura y seguridad

- React + TypeScript + Vite; gráficas Recharts.
- `src/lib/domain.ts`: validación, céntimos enteros, periodos, saldos, comparación y recurrencias. Sin React ni acceso a red.
- `src/lib/store.ts`: separa persistencia de demo y privada. Las escrituras privadas solo se aplican en pantalla después de confirmarlas el servidor.
- `worker/index.ts`: API del mismo origen. Cookies HttpOnly y SameSite=Strict; Secure y prefijo `__Host-` en HTTPS. Tokens aleatorios de 256 bits, almacenados como SHA-256, con caducidad de 12 horas.
- Contraseñas derivadas con PBKDF2-SHA256, sal individual y 100.000 iteraciones (límite de Web Crypto en Workers). Nunca se almacenan ni se registran en claro.
- Límite de intentos por IP y por cuenta, comprobación de Origin en escrituras, validación de cuerpos y límite de tamaño.
- Toda consulta financiera usa el usuario de la sesión, nunca un identificador de usuario proporcionado por el cliente.
- Snapshot JSON por usuario con revisión optimista: si otra pestaña ha escrito, se devuelve 409 en vez de sobrescribir su información.
- Cabeceras CSP, anti-iframe y nosniff; limpieza diaria de sesiones y límites caducados. El cron no envía recordatorios.
- La base D1 de FinanX es independiente de los otros productos del portafolio.

El snapshot simplifica la atomicidad para finanzas personales. Límite actual: 20.000 movimientos, 100 cuentas y 200 inversiones; CSV de 5.000 filas / 2 MB. Una evolución para historiales grandes requerirá tablas normalizadas, agregación SQL y paginación de servidor.

## Límites explícitos de esta primera versión

- La conexión bancaria requiere activar Enable Banking y autorizar al titular en el servidor. No consulta cotizaciones. Inversiones = inventario con valoraciones manuales; no es un motor de operaciones bursátiles. El capital ya invertido debe estar fuera de los saldos bancarios iniciales para no duplicarlo. Aportaciones y retiradas posteriores aún requieren reconciliación manual de saldos y posiciones.
- Las recurrencias son mensuales. No hay recordatorios push, envío de correo, recuperación de contraseña, verificación de correo ni doble factor. Usa un gestor de contraseñas; el formulario de alta informa de la falta de recuperación.
- Una sesión de demo puede sobrevivir si el navegador restaura la pestaña. Una pestaña duplicada puede recibir una copia inicial de la sesión. «Vaciar este espacio» elimina los datos de la demo actual.
- El botón de ocultar importes es una ayuda visual, no un mecanismo de autenticación.
- No hay modo offline para las finanzas privadas. Si un guardado falla, se conserva el estado anterior y se muestra el error.
- Las proyecciones son estimaciones mecánicas, no recomendaciones de inversión.

## Decisiones frente al documento de referencia

`ESPECIFICACION.md` se conserva intacto como contexto, no como instrucciones de ejecución. El usuario autorizó ampliar el producto e indicó Cloudflare. Por eso se usa Workers + D1 en lugar de Next.js + Supabase, y se incluyen inversiones, objetivos y presupuestos desde la primera versión.

Documentación de plataforma: [Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/) y [enrutado de SPA](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/).
# Dirección pública

FinanX se publica en https://pedrogomez.dev/proyecto/FinanX/. El Worker atiende únicamente esa ruta y sus subrutas, también bajo `www`. La dirección anterior de workers.dev redirige a la nueva. Se conserva la misma base D1; al cambiar de dominio hay que iniciar sesión de nuevo.

Los registros DNS web del dominio (A raíz y CNAME www) están en modo Proxied en Cloudflare, conservando sus destinos de Vercel para el resto del portafolio. Las rutas están declaradas en `wrangler.jsonc`. Los recursos y la API usan rutas relativas; el retorno de Enable Banking debe incluir `/proyecto/FinanX/api/bank/callback`.

© 2027 Pedro Gómez
