export const APP_PATH = "/proyecto/FinanX";

export function appBase(req: Request): string {
  const path = new URL(req.url).pathname;
  return path === APP_PATH || path.startsWith(APP_PATH + "/") ? APP_PATH : "";
}

export function appUrl(req: Request): URL {
  const url = new URL(req.url);
  url.pathname = url.pathname.slice(appBase(req).length) || "/";
  return url;
}
