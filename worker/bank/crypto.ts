const enc = new TextEncoder();
export function base64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes));
}
export function unbase64(value: string) {
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}
const url64 = (bytes: Uint8Array) =>
  base64(bytes).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
export async function sha256(value: string) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(value))),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
export function randomToken() {
  return url64(crypto.getRandomValues(new Uint8Array(32)));
}
function der(tag: number, data: Uint8Array): Uint8Array {
  const len = data.length;
  const length =
    len < 128 ? [len] : len < 256 ? [0x81, len] : [0x82, len >> 8, len & 255];
  return new Uint8Array([tag, ...length, ...data]);
}
export async function signJwt(
  appId: string,
  privatePem: string,
  now = Math.floor(Date.now() / 1000),
) {
  const pem = privatePem.replace(/\\n/g, "\n");
  let bytes = unbase64(pem.replace(/-----[^-]+-----/g, "").replace(/\s/g, ""));
  if (pem.includes("BEGIN RSA PRIVATE KEY"))
    bytes = der(
      0x30,
      new Uint8Array([
        2,
        1,
        0,
        0x30,
        0x0d,
        6,
        9,
        0x2a,
        0x86,
        0x48,
        0x86,
        0xf7,
        0x0d,
        1,
        1,
        1,
        5,
        0,
        ...der(4, bytes),
      ]),
    );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    bytes as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const data = [
    { typ: "JWT", alg: "RS256", kid: appId },
    {
      iss: "enablebanking.com",
      aud: "api.enablebanking.com",
      iat: now,
      exp: now + 3600,
    },
  ]
    .map((v) => url64(enc.encode(JSON.stringify(v))))
    .join(".");
  return (
    data +
    "." +
    url64(
      new Uint8Array(
        await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(data)),
      ),
    )
  );
}
async function aes(secret: string) {
  const bytes = unbase64(secret);
  if (bytes.length !== 32) throw Error("BANK_KEY_INVALID");
  return crypto.subtle.importKey(
    "raw",
    bytes as BufferSource,
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
export async function encrypt(value: string, secret: string, owner: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(owner) },
    await aes(secret),
    enc.encode(value),
  );
  return "v1." + base64(iv) + "." + base64(new Uint8Array(encrypted));
}
export async function decrypt(value: string, secret: string, owner: string) {
  const [version, iv, payload] = value.split(".");
  if (version !== "v1") throw Error("BANK_KEY_INVALID");
  return new TextDecoder().decode(
    await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: unbase64(iv) as BufferSource,
        additionalData: enc.encode(owner),
      },
      await aes(secret),
      unbase64(payload) as BufferSource,
    ),
  );
}
export async function identityHash(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    unbase64(secret) as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return url64(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(value))),
  );
}
export function maskIban(iban?: string) {
  if (!iban) return null;
  const clean = iban.replace(/\s/g, "");
  return `${clean.slice(0, 2)}•• •••• •••• •••• ${clean.slice(-4)}`;
}
