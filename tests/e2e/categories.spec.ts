import { expect, test } from "@playwright/test";
import { emptyState, today } from "../../src/lib/domain";

for (const mode of ["demo", "private"] as const) {
  test(`${mode}: create categories in review, persist and reuse them`, async ({
    page,
    baseURL,
  }) => {
    const state = emptyState();
    state.accounts.push({
      id: "a",
      name: "Cuenta",
      institution: "Banco",
      type: "checking",
      opening: 10000,
      openingDate: "2026-01-01",
      color: "#123456",
    });
    state.transactions = [1, 2, 3].map((n) => ({
      id: `tx${n}`,
      accountId: "a",
      type: "expense",
      amount: 500,
      date: today(),
      category: "Otros",
      description: `Parking ${n}`,
      needsReview: true,
    }));
    if (mode === "private") {
      // This test creates an account only against the local Worker.
      expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
      const headers = { Origin: baseURL! };
      const registration = await page.request.post("/api/register", {
        headers,
        data: {
          email: `categories-${Date.now()}@example.test`,
          password: "Categories-test-password-924!",
        },
      });
      expect(registration.ok()).toBe(true);
      const saved = await page.request.put("/api/state", {
        headers,
        data: { state, revision: 0 },
      });
      expect(saved.ok()).toBe(true);
    } else {
      await page.goto("/");
      await page.evaluate(
        (s) => sessionStorage.setItem("finanx-demo-v1", JSON.stringify(s)),
        state,
      );
    }
    await page.goto("/#review");
    await page.reload();
    const dialog = page.getByRole("dialog");
    const category = dialog.getByRole("combobox", {
      name: "Categoría",
      exact: true,
    });
    const name = dialog.getByRole("textbox", {
      name: "Nombre de la nueva categoría",
    });
    const save = dialog.getByRole("button", { name: "Guardar categoría" });
    await page
      .getByRole("button", { name: "Categorizar", exact: true })
      .first()
      .click();
    await category.selectOption("");
    await name.fill("Sin guardar");
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await page
      .getByRole("button", { name: "Categorizar", exact: true })
      .first()
      .click();
    await expect(category).toHaveValue("Otros");
    await expect(
      category.getByRole("option", { name: "Sin guardar" }),
    ).toHaveCount(0);
    await category.selectOption("");
    await name.fill("   ");
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("Escribe un nombre");
    await name.fill("  Aparcamiento  ");
    if (mode === "private") {
      await page.route("**/api/bank/review", (route) =>
        route.fulfill({
          status: 503,
          json: { error: "No se pudo guardar. Reinténtalo." },
        }),
      );
      await save.click();
      await expect(dialog.getByRole("alert")).toContainText("Reinténtalo");
      await expect(name).toHaveValue("  Aparcamiento  ");
      await page.unroute("**/api/bank/review");
      await dialog.getByRole("checkbox").check();
      await dialog
        .getByRole("textbox", { name: "Texto que identificar" })
        .fill("Parking 1");
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `test-results/category-${mode}-mobile.png`,
      animations: "disabled",
    });
    await save.click();
    await expect(dialog).not.toBeVisible();
    await expect(
      page.getByRole("heading", { name: "2 movimientos por revisar" }),
    ).toBeVisible();
    await page.reload();
    await page
      .getByRole("button", { name: "Categorizar", exact: true })
      .first()
      .click();
    await expect(
      category.getByRole("option", { name: "Aparcamiento", exact: true }),
    ).toHaveCount(1);
    await category.selectOption("");
    await name.fill("APARCAMIENTO");
    await save.click();
    await expect(dialog).not.toBeVisible();
    const stored =
      mode === "private"
        ? (await (await page.request.get("/api/state")).json()).state
        : await page.evaluate(() =>
            JSON.parse(sessionStorage.getItem("finanx-demo-v1")!),
          );
    expect(stored.customCategories).toEqual(["Aparcamiento"]);
    expect(
      stored.transactions
        .slice(0, 2)
        .map((t: { category: string }) => t.category),
    ).toEqual(["Aparcamiento", "Aparcamiento"]);
    if (mode === "private") {
      await page
        .getByRole("button", { name: "Editar regla parking 1" })
        .click();
      await expect(category).toHaveValue("Aparcamiento");
      await category.selectOption("");
      await name.fill("Comer fuera");
      await dialog
        .getByRole("textbox", { name: "Texto que identificar" })
        .fill("Parking 1");
      await dialog
        .getByRole("combobox", { name: "Coincidencia" })
        .selectOption("exact");
      await dialog
        .getByRole("spinbutton", { name: "Prioridad de la regla" })
        .fill("7");
      await expect(
        dialog.getByText(/Se actualizará 1 movimiento/),
      ).toBeVisible();
      const saveRule = dialog.getByRole("button", {
        name: "Guardar regla",
        exact: true,
      });
      await page.route("**/api/bank/rules/*", (route) =>
        route.fulfill({
          status: 503,
          json: { error: "No se pudo guardar la regla." },
        }),
      );
      await saveRule.click();
      await expect(dialog.getByRole("alert")).toContainText(
        "No se pudo guardar",
      );
      await expect(name).toHaveValue("Comer fuera");
      await page.unroute("**/api/bank/rules/*");
      await page.screenshot({
        path: "test-results/edit-rule-mobile.png",
        animations: "disabled",
      });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      await saveRule.click();
      await expect(dialog).not.toBeVisible();
      await page.reload();
      await expect(page.locator(".bank-rule")).toContainText("Comer fuera");
      await page
        .getByRole("button", { name: "Editar regla parking 1" })
        .click();
      await expect(category).toHaveValue("Comer fuera");
      await expect(
        dialog.getByRole("combobox", { name: "Coincidencia" }),
      ).toHaveValue("exact");
      await expect(
        dialog.getByRole("spinbutton", { name: "Prioridad de la regla" }),
      ).toHaveValue("7");
      await category.selectOption("Ocio");
      await dialog
        .getByRole("checkbox", {
          name: "Actualizar también los movimientos existentes",
        })
        .uncheck();
      await saveRule.click();
      await expect(dialog).not.toBeVisible();
      await expect(page.locator(".bank-rule")).toContainText("Ocio");
      const afterEdit = (await (await page.request.get("/api/state")).json())
        .state;
      expect(afterEdit.transactions[0].category).toBe("Comer fuera");
      expect(afterEdit.transactions[1].category).toBe("Aparcamiento");
      expect(afterEdit.customCategories).toEqual([
        "Aparcamiento",
        "Comer fuera",
      ]);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page
      .getByRole("button", { name: "Movimientos", exact: true })
      .click();
    await page.keyboard.press("n");
    await expect(
      dialog.getByRole("button", { name: "Aparcamiento", exact: true }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Ingreso", exact: true }).click();
    await expect(
      dialog.getByRole("button", { name: "Aparcamiento", exact: true }),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await page
      .getByRole("button", { name: "Presupuestos", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Definir presupuesto", exact: true })
      .click();
    await expect(
      category.getByRole("option", { name: "Aparcamiento", exact: true }),
    ).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cerrar", exact: true }).click();
    await page
      .getByRole("button", { name: "Recurrentes", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Añadir recurrente", exact: true })
      .first()
      .click();
    await expect(
      category.getByRole("option", { name: "Aparcamiento", exact: true }),
    ).toHaveCount(1);
  });
}
