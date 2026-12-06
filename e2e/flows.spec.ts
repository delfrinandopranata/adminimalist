import { expect, test, type Page } from "@playwright/test";

const PW = "demo-password-1";
const SECRET = `NL91-ABNA-${Date.now()}`;
const TITLE = `Conference ${Date.now()}`;

async function login(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.fill("#email", email);
  await page.fill("#password", PW);
  await page.click("button[type=submit]");
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test("Expense Request: submit, approve, pay — hidden bank account never shown to manager", async ({ page, request }) => {
  await login(page, "alice@acme.test");
  await page.goto("/t/acme");
  await page.click("text=Expense Request");
  await page.click("text=New Expense Request");
  await page.click("button:has-text('Create')");
  await expect(page.locator(".error")).toContainText("Title is required");   // actionable validation
  await page.fill("#f_title", TITLE);
  await page.fill("#f_amount", "1250");
  await page.selectOption("#f_category", "travel");
  await page.fill("#f_bank_account", SECRET);
  await page.click("button:has-text('Create')");
  await expect(page.getByTestId("state")).toHaveText("draft");
  await expect(page.getByTestId("v-bank_account")).toHaveText(SECRET);
  await page.click("button:has-text('Submit')");
  await expect(page.getByTestId("state")).toHaveText("submitted");
  const url = page.url();

  await login(page, "mark@acme.test");
  await page.goto("/t/acme/notifications");
  await expect(page.locator(".notification", { hasText: TITLE }).first()).toContainText("[restricted]");
  await expect(page.locator("body")).not.toContainText(SECRET);
  await page.goto(url);
  await expect(page.getByTestId("v-title")).toHaveText(TITLE);
  await expect(page.getByTestId("v-bank_account")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(SECRET);
  await page.fill("#f_approver_note", "Looks fine");
  await page.click("button:has-text('Save')");
  await expect(page.getByTestId("v-approver_note")).toHaveText("Looks fine");
  await page.fill("#body", "Approved via UI");
  await page.click("button:has-text('Comment')");
  await expect(page.locator("text=Approved via UI")).toBeVisible();
  await page.click("button:has-text('Approve')");
  await expect(page.getByTestId("state")).toHaveText("approved");
  // search / report / export as manager never reveal the hidden value
  await page.goto(`/t/acme/a/expenses?q=${encodeURIComponent(SECRET)}`);
  await expect(page.locator("text=No records")).toBeVisible();
  await page.goto("/t/acme/a/expenses/reports");
  await expect(page.locator("h2", { hasText: "Spend by category" })).toBeVisible();
  const csv = await page.request.get("/api/t/acme/a/expenses/export");
  expect(csv.status()).toBe(200);
  const text = await csv.text();
  expect(text).toContain(TITLE);
  expect(text).not.toContain(SECRET);
  const api = await page.request.get(url.replace("/t/acme/a/expenses/r/", "/api/t/acme/a/expenses/records/"));
  expect(JSON.stringify(await api.json())).not.toContain(SECRET);

  await login(page, "fiona@acme.test");
  await page.goto(url);
  await expect(page.getByTestId("v-bank_account")).toHaveText(SECRET);
  await page.click("button:has-text('Mark paid')");
  await expect(page.getByTestId("state")).toHaveText("paid");

  // unauthenticated API access is rejected
  const anon = await request.get("/api/t/acme/a/expenses/records");
  expect(anon.status()).toBe(401);
});

test("Leave Request (second app): medical note hidden from manager, visible to HR", async ({ page }) => {
  const reason = `Surgery ${Date.now()}`;
  await login(page, "alice@acme.test");
  await page.goto("/t/acme/a/leave/new");
  await page.fill("#f_reason", reason);
  await page.selectOption("#f_leave_type", "sick");
  await page.fill("#f_start_date", "2025-05-01");
  await page.fill("#f_days", "3");
  await page.fill("#f_medical_note", "knee arthroscopy");
  await page.click("button:has-text('Create')");
  await page.click("button:has-text('Submit')");
  await expect(page.getByTestId("state")).toHaveText("submitted");
  const url = page.url();

  await login(page, "mark@acme.test");
  await page.goto(url);
  await expect(page.locator("body")).not.toContainText("arthroscopy");
  await page.click("button:has-text('Approve')");
  await expect(page.getByTestId("state")).toHaveText("approved");

  await login(page, "hana@acme.test");
  await page.goto(url);
  await expect(page.getByTestId("v-medical_note")).toHaveText("knee arthroscopy");
  await page.goto("/t/acme/notifications");
  await expect(page.locator(".notification", { hasText: reason }).first()).toBeVisible();
});

test("cross-tenant and permission states", async ({ page }) => {
  await login(page, "eve@globex.test");
  const r = await page.goto("/t/acme");
  expect(r?.status()).toBe(404);
  const api = await page.request.get("/api/t/acme/a/expenses/records");
  expect(api.status()).toBe(404);
  await page.goto("/t/globex/a/expenses");
  await expect(page.locator("text=No records")).toBeVisible();               // empty state

  await login(page, "alice@acme.test");
  expect((await page.goto("/t/acme/admin"))?.status()).toBe(404);            // permission state
  expect((await page.goto("/t/acme/a/expenses/reports"))?.status()).toBe(404);
});

test("admin manages roles and policies through the UI; revocation takes effect", async ({ page }) => {
  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin");
  await page.fill("input[name=app]", "expenses");
  await page.fill("input[name=role]", "employee");
  await page.selectOption("select[name=action]", "edit");
  await page.selectOption("select[name=scope]", "app");
  await page.click("button:has-text('Add policy')");
  await expect(page.locator(".error")).toContainText('cannot be paired');

  await page.fill('input[aria-label="roles for alice@acme.test"]', "");
  await page.locator("tr", { hasText: "alice@acme.test" }).locator("button:has-text('Save')").click();
  await login(page, "alice@acme.test");
  expect((await page.goto("/t/acme/a/expenses"))?.status()).toBe(404);       // revoked immediately

  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin");
  await page.fill('input[aria-label="roles for alice@acme.test"]', "employee");
  await page.locator("tr", { hasText: "alice@acme.test" }).locator("button:has-text('Save')").click();
  await expect(page.locator("text=member.roles").first()).toBeVisible();     // audit record of access change
});
