import { expect, it } from "vitest";
import {
  availableCategories,
  emptyState,
  rememberCategory,
  resolveCategory,
  stateSchema,
} from "../src/lib/domain";

it("reads old snapshots and retains categories through backup validation", () => {
  const old = stateSchema.parse(emptyState());
  const saved = rememberCategory(
    old,
    resolveCategory(old, "  Mascotas   y cuidados "),
  );
  const restored = stateSchema.parse(JSON.parse(JSON.stringify(saved)));
  expect(availableCategories(restored)).toContain("Mascotas y cuidados");
  expect(resolveCategory(restored, "MASCOTAS Y CUIDADOS")).toBe(
    "Mascotas y cuidados",
  );
  expect(
    rememberCategory(restored, "Mascotas y cuidados").customCategories,
  ).toHaveLength(1);
  expect(
    rememberCategory(old, resolveCategory(old, " otros ")).customCategories,
  ).toBeUndefined();
});

it("rejects invalid names and keeps a saved category after its transactions are deleted", () => {
  const saved = rememberCategory(emptyState(), "Aparcamiento");
  expect(availableCategories({ ...saved, transactions: [] })).toContain(
    "Aparcamiento",
  );
  expect(() => resolveCategory(saved, "   ")).toThrow("Escribe un nombre");
  expect(() => resolveCategory(saved, "a".repeat(121))).toThrow(
    "120 caracteres",
  );
  expect(
    stateSchema.safeParse({ ...saved, customCategories: [""] }).success,
  ).toBe(false);
});
