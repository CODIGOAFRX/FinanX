// Provision server secrets without printing them or putting key material in argv.
// Example: node scripts/configure-banking.mjs --app-id UUID --private-key C:/keys/app.pem --user-id UUID --environment SANDBOX
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomBytes, createPrivateKey } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){if(!args[i].startsWith('--')||!args[i+1])throw Error('Usa pares --opción valor.');options[args[i].slice(2)]=args[i+1];}
const uuid=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
if(!uuid.test(options['app-id']||'')||!uuid.test(options['user-id']||'')||!options['private-key']||!['SANDBOX','PRODUCTION'].includes(options.environment))throw Error('Faltan --app-id, --private-key, --user-id y --environment SANDBOX o PRODUCTION.');
const privateKey=readFileSync(resolve(options['private-key']),'utf8');const key=createPrivateKey(privateKey);
if(key.asymmetricKeyType!=='rsa'||(key.asymmetricKeyDetails?.modulusLength||0)<2048)throw Error('La clave debe ser RSA de al menos 2048 bits.');
const redirect=options.redirect||'https://pedrogomez.dev/proyecto/FinanX/api/bank/callback';if(new URL(redirect).protocol!=='https:')throw Error('Para el despliegue remoto usa un retorno HTTPS.');
const encryptionPath=resolve(options['encryption-key-file']||'.bank-secrets/encryption.key');
let encryptionKey;
if(existsSync(encryptionPath))encryptionKey=readFileSync(encryptionPath,'utf8').trim();
else {mkdirSync(dirname(encryptionPath),{recursive:true});encryptionKey=randomBytes(32).toString('base64');writeFileSync(encryptionPath,encryptionKey,{mode:0o600,flag:'wx'});}
if(Buffer.from(encryptionKey,'base64').length!==32)throw Error('La clave de cifrado debe contener exactamente 32 bytes en base64.');
const payload={ENABLE_BANKING_APP_ID:options['app-id'],ENABLE_BANKING_PRIVATE_KEY:key.export({type:'pkcs8',format:'pem'}).toString(),ENABLE_BANKING_REDIRECT_URL:redirect,ENABLE_BANKING_ENVIRONMENT:options.environment,BANK_TOKEN_ENCRYPTION_KEY:encryptionKey,BANK_ALLOWED_USER_IDS:options['user-id']};
const wrangler=resolve('node_modules/wrangler/bin/wrangler.js');
const result=spawnSync(process.execPath,[wrangler,'secret','bulk'],{input:JSON.stringify(payload),encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true});
if(result.status!==0){console.error('No se pudieron instalar los secretos en Cloudflare. Comprueba la sesión de Wrangler; ningún secreto se ha mostrado.');process.exit(1);}
console.log('Configuración bancaria instalada. Conserva la clave de cifrado local en un lugar seguro; no la sustituyas al cambiar de aplicación.');
