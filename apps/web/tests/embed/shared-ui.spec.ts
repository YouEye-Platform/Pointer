import { expect, test } from "@playwright/test";

test("full screens share React, isolate hosts and unmount without changing the host", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem("pointer_token", "must-not-enter-embedded-requests"));
  await page.goto("/");
  const first = page.locator("#pointer-one");
  const second = page.locator("#pointer-two");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await expect(settings.getByRole("navigation")).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await expect(settings.locator(".pointer-root")).toHaveCSS("color", "rgb(18, 52, 86)");
  await page.evaluate(() => (window as any).pointerSettings.navigate("/groups"));
  await expect(settings.getByRole("heading", { name: "Model groups", exact: true })).toBeVisible();
  await expect(first.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await expect(second.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await expect(first.getByRole("button", { name: "Menu", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Host count 0" }).click();
  await expect(page.getByRole("button", { name: "Host count 1" })).toHaveCSS("color", "rgb(18, 52, 86)");
  expect(await page.locator("html").getAttribute("data-theme")).toBe("light");
  expect(await page.locator("iframe").count()).toBe(0);
  await first.getByRole("button", { name: "Menu", exact: true }).click();
  await first.getByRole("link", { name: "Model groups", exact: true }).click();
  await expect(first.getByRole("heading", { name: "Model groups", exact: true })).toBeVisible();
  await expect(second.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await first.getByRole("button", { name: "New group", exact: true }).first().click();
  await expect(first.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(first.getByRole("dialog")).not.toBeVisible();
  await expect(first.getByRole("button", { name: "New group", exact: true }).first()).toBeFocused();
  expect(await page.evaluate(() => (window as any).fixtureRequests)).toContain("pointer-one:/api/groups");
  await page.screenshot({ path: "test-results/pointer-shared-ui.png", fullPage: true });
  await page.evaluate(() => (window as any).pointerOne.unmount());
  await expect(first.getByRole("heading")).toHaveCount(0);
  await expect(second.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Host count 1" }).click();
  await expect(page.getByRole("button", { name: "Host count 2" })).toBeVisible();
  expect(errors).toEqual([]);
  await page.evaluate(() => (window as any).pointerSettings.unmount());
  expect(await settings.getAttribute("data-pointer-navigation")).toBeNull();
});

test("locale updates preserve drafts and remain isolated between factory mounts", async ({page}) => {
  await page.goto("/");
  const first = page.locator("#pointer-one"), second = page.locator("#pointer-two");
  await expect(first.getByRole("heading", {name:"Providers",exact:true})).toBeVisible();
  await page.evaluate(() => (window as any).pointerOne.setLocale("ru-RU"));
  await expect(first.getByRole("heading", {name:"Провайдеры",exact:true})).toBeVisible();
  await expect(second.getByRole("heading", {name:"Providers",exact:true})).toBeVisible();
  await page.evaluate(() => (window as any).pointerOne.navigate("/groups"));
  const groups = first.getByRole("heading", {level:1});
  await expect(groups).toContainText("Группы моделей");
  await first.getByRole("button", {name:"Новая группа",exact:true}).first().click();
  const dialog = first.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const input = dialog.locator("input").first();
  await input.fill("Draft <script> & private");
  await page.evaluate(() => (window as any).pointerOne.setLocale("de-DE"));
  await expect(first.getByRole("heading").first()).toContainText("Modellgruppen");
  await expect(input).toHaveValue("Draft <script> & private");
  await expect(second.getByRole("heading", {name:"Providers",exact:true})).toBeVisible();
  for (const [locale,label] of [["fr-FR","Groupes de modèles"],["es-MX","Grupos de modelos"],["unsupported","Model groups"]]) {
    await page.evaluate(locale => (window as any).pointerOne.setLocale(locale), locale);
    await expect(first.getByRole("heading").first()).toContainText(label);
    await expect(input).toHaveValue("Draft <script> & private");
  }
  await expect(first.locator("script")).toHaveCount(0);
});

test("a dialog opens above the host page's own sticky header and dims it", async ({page}) => {
  await page.goto("/");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", {name: "Providers", exact: true})).toBeVisible();
  await page.evaluate(() => (window as any).pointerSettings.navigate("/groups"));
  await settings.getByRole("button", {name: "New group", exact: true}).first().click();
  const dialog = settings.getByRole("dialog");
  await expect(dialog).toBeVisible();
  // The host's header is sticky with z-index 50 and Pointer's host is an isolated container: only the browser's
  // top layer puts the dialog above it, across the whole window.
  const top = await page.evaluate(() => {
    const host = document.querySelector("#pointer-settings")!;
    const x = innerWidth - 20, y = 20;
    const inside = host.shadowRoot!.elementFromPoint(x, y);
    return {
      page: document.elementFromPoint(x, y)?.id,
      inside: inside?.className,
      modal: host.shadowRoot!.querySelector("dialog")?.matches(":modal") ?? false,
      backdrop: (() => { const box = host.shadowRoot!.querySelector(".modal-backdrop")!.getBoundingClientRect(); return [box.left, box.top, box.width, box.height]; })(),
      window: [innerWidth, innerHeight],
    };
  });
  expect(top.page).toBe("pointer-settings");
  expect(top.modal).toBe(true);
  expect(top.inside).toBe("modal-backdrop");
  expect(top.backdrop).toEqual([0, 0, ...top.window]);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.elementFromPoint(innerWidth - 20, 20)?.id)).toBe("host-header");
});
