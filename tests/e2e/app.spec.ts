import { test, expect } from "@playwright/test";
test("demo CRUD, transfer neutrality, persistence, mobile and navigation", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Tu dinero, con perspectiva." }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.screenshot({
    path: "test-results/dashboard-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  const before = await page
    .locator(".stat-card")
    .nth(1)
    .locator(".stat-value")
    .innerText();
  await page.keyboard.press("n");
  await expect(page.getByRole("dialog")).toBeVisible();
  await page
    .getByRole("textbox", { name: "Importe", exact: true })
    .fill("12,50");
  await page.getByRole("button", { name: "Alimentación", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Concepto · opcional" })
    .fill("Compra de prueba E2E");
  await page
    .getByRole("button", { name: "Guardar movimiento", exact: true })
    .click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page.getByRole("button", { name: "Movimientos", exact: true }).click();
  await page
    .getByRole("textbox", { name: "Buscar movimiento" })
    .fill("Compra de prueba E2E");
  await expect(page.locator(".transaction-row")).toHaveCount(1);
  await page.reload();
  await page
    .getByRole("textbox", { name: "Buscar movimiento" })
    .fill("Compra de prueba E2E");
  await expect(page.locator(".transaction-row")).toHaveCount(1);
  await page
    .getByRole("button", { name: "Vista general", exact: true })
    .click();
  expect(
    await page.locator(".stat-card").nth(1).locator(".stat-value").innerText(),
  ).not.toBe(before);
  const expenses = await page
    .locator(".stat-card")
    .nth(1)
    .locator(".stat-value")
    .innerText();
  const wealth = await page.locator(".big-number").innerText();
  await page.keyboard.press("n");
  await page
    .getByRole("button", { name: "Transferencia", exact: true })
    .click();
  await page.getByRole("textbox", { name: "Importe", exact: true }).fill("100");
  await page
    .getByRole("button", { name: "Guardar movimiento", exact: true })
    .click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(
    await page.locator(".stat-card").nth(1).locator(".stat-value").innerText(),
  ).toBe(expenses);
  expect(await page.locator(".big-number").innerText()).toBe(wealth);
  for (const name of [
    "Cuentas",
    "Inversiones",
    "Presupuestos",
    "Recurrentes",
    "Análisis",
    "Importar CSV",
    "Ajustes",
  ]) {
    await page.getByRole("button", { name, exact: true }).first().click();
    await expect(page.locator("main h1")).toBeVisible();
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Abrir menú" }).click();
  await page
    .getByRole("button", { name: "Vista general", exact: true })
    .click();
  await page.screenshot({
    path: "test-results/dashboard-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page
    .getByRole("button", { name: "Añadir movimiento", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  const fresh = await context.browser()!.newContext();
  const other = await fresh.newPage();
  await other.goto("/#transactions");
  await other
    .getByRole("textbox", { name: "Buscar movimiento" })
    .fill("Compra de prueba E2E");
  await expect(other.locator(".transaction-row")).toHaveCount(0);
  await fresh.close();
  expect(errors).toEqual([]);
});
test("CSV preview and duplicate suppression", async ({ page }) => {
  await page.goto("/#import");
  const date = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Madrid",
  }).format(new Date());
  const file = {
    name: "test.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `fecha;importe;descripcion;categoria\n${date};-25,50;Importación E2E;Alimentación`,
    ),
  };
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(
    page.getByRole("button", { name: "Importar 1 movimientos" }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Importar 1 movimientos" }).click();
  await expect(page.getByRole("status")).toContainText(
    "1 movimientos importados",
  );
  await page.locator("input[type=file]").setInputFiles(file);
  await expect(page.getByText("1 duplicados", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Importar 0 movimientos" }),
  ).toBeDisabled();
});
test("private registration, persistence, logout and tenant isolation", async ({
  browser,
}) => {
  const a = await browser.newContext(),
    b = await browser.newContext();
  const pa = await a.newPage(),
    pb = await b.newPage();
  const stamp = Date.now();
  for (const [p, email] of [
    [pa, `a-${stamp}@example.com`],
    [pb, `b-${stamp}@example.com`],
  ] as const) {
    await p.goto("/");
    await p
      .getByRole("button", { name: "Iniciar sesión", exact: true })
      .click();
    await p
      .getByRole("button", { name: "Crear mi cuenta privada", exact: true })
      .click();
    await p.getByRole("textbox", { name: "Correo electrónico" }).fill(email);
    await p
      .getByLabel("Contraseña", { exact: true })
      .fill("Finanx-test-password-924!");
    await p
      .getByRole("button", { name: "Crear cuenta privada", exact: true })
      .click();
    await expect(p.getByRole("dialog")).not.toBeVisible();
    await expect(
      p.getByText("Tu espacio privado.", { exact: true }),
    ).toBeVisible();
  }
  await pa.getByRole("button", { name: "Cuentas", exact: true }).click();
  await pa.getByRole("button", { name: "Añadir cuenta", exact: true }).click();
  await pa
    .getByRole("textbox", { name: "Nombre", exact: true })
    .fill("Solo usuario A");
  await pa.getByRole("textbox", { name: "Banco o entidad" }).fill("Mi banco");
  await pa.getByRole("textbox", { name: "Saldo inicial (€)" }).fill("1234,56");
  await pa.getByRole("button", { name: "Guardar", exact: true }).click();
  await expect(pa.getByRole("dialog")).not.toBeVisible();
  await pa.reload();
  await expect(pa.getByText("Solo usuario A", { exact: true })).toBeVisible();
  const dataB = await pb.evaluate(async () =>
    fetch("/api/state").then((r) => r.json()),
  );
  expect(dataB.state.accounts).toHaveLength(0);
  const dataA = await pa.evaluate(async () =>
    fetch("/api/state").then((r) => r.json()),
  );
  expect(dataA.state.accounts[0].name).toBe("Solo usuario A");
  const conflict = await pa.evaluate(async (state) => {
    const r = await fetch("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ state, revision: 0 }),
    });
    return r.status;
  }, dataA.state);
  expect(conflict).toBe(409);
  const forgery = await a.request.put("/api/state", {
    headers: {
      Origin: "https://evil.example",
      "Content-Type": "application/json",
    },
    data: { state: dataA.state, revision: dataA.revision },
  });
  expect(forgery.status()).toBe(403);
  await pa.getByRole("button", { name: "Salir", exact: true }).click();
  await expect(
    pa.getByText("Estás en modo explorador.", { exact: true }),
  ).toBeVisible();
  expect((await a.request.get("/api/state")).status()).toBe(401);
  await a.close();
  await b.close();
});
