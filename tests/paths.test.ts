import { describe, expect, it, vi } from "vitest";
import worker from "../worker/index";
import { appBase, appUrl } from "../worker/paths";

describe("portfolio deployment", () => {
  it("isolates FinanX paths without matching similarly named projects", () => {
    const req = new Request("https://pedrogomez.dev/proyecto/FinanX/api/bank/callback?code=test");
    expect(appBase(req)).toBe("/proyecto/FinanX");
    expect(appUrl(req).pathname).toBe("/api/bank/callback");
    expect(appUrl(req).search).toBe("?code=test");
    expect(appBase(new Request("https://pedrogomez.dev/proyecto/FinanX-other"))).toBe("");
  });
  it("serves nested assets from the existing bundle and canonicalizes the slash", async () => {
    const fetch = vi.fn(async () => new Response("asset"));
    const env = { ASSETS: { fetch } } as any;
    const redirect = await worker.fetch(new Request("https://pedrogomez.dev/proyecto/FinanX"), env);
    expect(redirect.headers.get("Location")).toBe("https://pedrogomez.dev/proyecto/FinanX/");
    await worker.fetch(new Request("https://pedrogomez.dev/proyecto/FinanX/assets/app.js"), env);
    expect((fetch.mock.calls[0] as unknown as [Request])[0].url).toBe("https://pedrogomez.dev/assets/app.js");
  });
  it("redirects old host preserving the requested page and query", async () => {
    const response = await worker.fetch(new Request("https://finanx.pedrojgomezperez.workers.dev/?bank_error=expired"), {
      PUBLIC_APP_URL: "https://pedrogomez.dev/proyecto/FinanX/",
    } as any);
    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe("https://pedrogomez.dev/proyecto/FinanX/?bank_error=expired");
  });
});
