import { expect, test } from "@playwright/test";
import { emptyState } from "../../src/lib/domain";

test("background sync refreshes the shared balance after leaving the overview", async ({ page }) => {
  const state = emptyState();
  state.accounts.push({ id: "bank", name: "Cuenta sincronizada", institution: "Banco", type: "checking", opening: 0, openingDate: "2026-01-01", color: "#355b40" });
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let started!: () => void;
  const syncing = new Promise<void>(resolve => { started = resolve; });
  let revision = 0;
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    let data: unknown;
    if (path === "/api/session") data = { user: "sync@example.test" };
    else if (path === "/api/state") data = { state, revision };
    else if (path === "/api/bank/status") data = { configured: true, allowed: true };
    else if (path === "/api/bank/connections") data = { connections: [{ id: "c", status: "active", lastSync: revision ? new Date().toISOString() : null, accounts: [{ enabled: true }] }] };
    else if (path.endsWith("/sync")) {
      started();
      await pending;
      state.accounts[0].opening = 123456;
      revision++;
      data = { imported: 0 };
    } else throw Error("Unexpected API " + path);
    await route.fulfill({ json: data });
  });
  await page.goto("/");
  await syncing;
  await page.getByRole("button", { name: "Cuentas", exact: true }).click();
  release();
  await expect(page.getByText(/1234,56/).first()).toBeVisible();
});
test("public demo keeps bank access private and preserves CSV", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/#banks");
  await expect(
    page.getByRole("heading", { name: "Tu banco, en tu espacio privado." }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Conectar banco", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Importar CSV", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Arrastra tu CSV hasta aquí" }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#banks");
  await expect(
    page.getByRole("heading", { name: "Tu banco, en tu espacio privado." }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(errors).toEqual([]);
});
test("private bank mapping, sync, review and visible consent status", async ({
  page,
}) => {
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Madrid",
  }).format(new Date());
  const state: any = {
    version: 1,
    accounts: [
      {
        id: "a",
        name: "Mi cuenta",
        institution: "Banco demo",
        type: "checking",
        opening: 10000,
        openingDate: "2026-01-01",
        color: "#123456",
      },
    ],
    transactions: [
      {
        id: "tx",
        accountId: "a",
        type: "expense",
        amount: 1250,
        date,
        description: "Mercadona centro",
        category: "Otros",
        source: "bank",
        needsReview: true,
      },
    ],
    rules: [],
    holdings: [],
    budgets: [],
    goals: [],
    settings: { name: "Prueba bancaria", monthStart: 1 },
  };
  const c: any = {
    id: "conn",
    name: "Banco de prueba",
    country: "ES",
    status: "expiring",
    expires: new Date(Date.now() + 10 * 864e5).toISOString(),
    lastSync: null,
    error: null,
    accounts: [
      {
        id: "link",
        accountId: null,
        name: "Cuenta corriente",
        iban: "ES•• •••• •••• •••• 1234",
        currency: "EUR",
        enabled: false,
        available: true,
        initializing: false,
      },
    ],
  };
  let revision = 0,
    rules: any[] = [];
  await page.route("**/api/**", async (route) => {
    const req = route.request(),
      path = new URL(req.url()).pathname;
    let data: any = {};
    if (path === "/api/session") data = { user: "fixture@example.com" };
    else if (path === "/api/state") data = { state, revision };
    else if (path === "/api/bank/status")
      data = {
        configured: true,
        allowed: true,
        environment: "SANDBOX",
        userId: "fixture",
      };
    else if (path === "/api/bank/connections") data = { connections: [c] };
    else if (path === "/api/bank/rules") data = { rules };
    else if (path === "/api/bank/map") {
      const payload = req.postDataJSON();
      expect(payload.linkId).toBe("link");
      expect(payload.accountId).toBe("a");
      c.accounts[0].accountId = "a";
      c.accounts[0].enabled = true;
      data = { state, revision: ++revision };
    } else if (path.endsWith("/sync")) {
      c.lastSync = new Date().toISOString();
      data = {
        imported: 0,
        duplicatesSkipped: 1,
        pendingSkipped: 2,
        needsReview: 1,
        errors: [],
        state,
        revision: ++revision,
      };
    } else if (path === "/api/bank/review") {
      const payload = req.postDataJSON();
      state.transactions[0].category = payload.category;
      state.transactions[0].needsReview = false;
      rules = [
        {
          id: "rule",
          match_text: payload.rule.text,
          match_type: "contains",
          category: payload.category,
          priority: 0,
        },
      ];
      data = { state, revision: ++revision };
    } else throw Error("Unexpected mocked endpoint " + path);
    await route.fulfill({ json: data });
  });
  await page.goto("/#banks");
  await expect(
    page.getByText("Próximo a caducar", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Asociar", exact: true }).click();
  await page.getByRole("combobox", { name: "Asociar con" }).selectOption("a");
  await page.getByRole("button", { name: "Guardar asociación" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("button", { name: "Sincronizar", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("2 pendientes omitidos");
  await page.screenshot({
    path: "test-results/banking-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Por revisar", exact: true }).click();
  await page.getByRole("button", { name: "Categorizar", exact: true }).click();
  await page
    .getByRole("combobox", { name: "Categoría", exact: true })
    .selectOption("Alimentación");
  await page.getByRole("checkbox").check();
  await page
    .getByRole("textbox", { name: "Texto que identificar" })
    .fill("mercadona");
  await page.getByRole("button", { name: "Guardar categoría" }).click();
  await expect(
    page.getByRole("heading", { name: "0 movimientos por revisar" }),
  ).toBeVisible();
  await expect(page.locator(".bank-rule")).toContainText("mercadona");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#banks");
  await expect(
    page.getByText("Próximo a caducar", { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/banking-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
});
