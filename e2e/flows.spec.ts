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
  await expect(async () => {
    await page.goto("/t/acme/notifications");
    await expect(page.locator(".notification", { hasText: TITLE }).first()).toContainText("[restricted]", { timeout: 500 });
  }).toPass({ timeout: 20000 });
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
  await page.goto("/t/acme/a/expenses/reports?state=approved");
  await expect(page.locator("h2", { hasText: "Spend by category" })).toBeVisible();
  await expect(page.locator("td", { hasText: "approved" }).first()).toBeVisible();   // report shows resulting status
  const exportRows = page.locator("[data-testid=export-row]");
  const before = await exportRows.count();
  await page.click("button:has-text('Generate CSV export')");
  await expect(exportRows).toHaveCount(Math.min(before + 1, 20));                       // our request is now the newest row
  const link = page.locator("[data-testid=export-row]").first().locator("a", { hasText: "Download" });
  await expect(async () => { await page.reload(); await expect(link).toBeVisible({ timeout: 500 }); }).toPass({ timeout: 20000 });
  const csv = await page.request.get((await link.getAttribute("href"))!);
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
  await expect(async () => {
    await page.goto("/t/acme/notifications");
    await expect(page.locator(".notification", { hasText: reason }).first()).toBeVisible({ timeout: 500 });
  }).toPass({ timeout: 20000 });
});

test("cross-tenant and permission states", async ({ page }) => {
  await login(page, "eve@globex.test");
  await page.goto("/t/acme");
  await expect(page.locator("h1")).toHaveText("Not found");
  const api = await page.request.get("/api/t/acme/a/expenses/records");
  expect(api.status()).toBe(404);
  await page.goto("/t/globex/a/expenses");
  await expect(page.locator("text=No records")).toBeVisible();               // empty state

  await login(page, "alice@acme.test");
  await page.goto("/t/acme/admin");                                          // permission state
  await expect(page.locator("h1")).toHaveText("Not found");
  await page.goto("/t/acme/a/expenses/reports");
  await expect(page.locator("h1")).toHaveText("Not found");
  expect((await page.request.post("/api/t/acme/a/expenses/exports")).status()).toBe(403);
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
  await page.goto("/t/acme/a/expenses");                                     // revoked immediately
  await expect(page.locator("h1")).toHaveText("Not found");
  expect((await page.request.get("/api/t/acme/a/expenses/records")).status()).toBe(404);

  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin");
  await page.fill('input[aria-label="roles for alice@acme.test"]', "employee");
  await page.locator("tr", { hasText: "alice@acme.test" }).locator("button:has-text('Save')").click();
  await expect(page.locator("text=member.roles").first()).toBeVisible();     // audit record of access change
});

test("form builder: create, preview, publish a new app, then submit it as an employee", async ({ page }) => {
  const slug = `visit-${Date.now()}`;
  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin/apps");
  await page.fill("#slug", slug);
  await page.fill("#name", "Site Visit");
  await page.click("button:has-text('Create draft')");
  await expect(page.getByTestId("published-version")).toHaveText("none");
  await expect(page.locator("fieldset label", { hasText: "Title" })).toBeVisible();          // preview
  const def = JSON.parse(await page.locator("textarea[name=definition]").inputValue());
  def.fields.push({ name: "bogus", label: "Bogus", type: "select" });
  await page.fill("textarea[name=definition]", JSON.stringify(def));
  await page.click("button:has-text('Save draft')");
  await expect(page.locator(".error")).toContainText("select needs options");                // actionable validation
  await page.click("button:has-text('Publish draft')");
  await expect(page.getByTestId("published-version")).toHaveText("1");
  // grant employees access through the policy UI
  await page.goto("/t/acme/admin");
  for (const [action, scope, field] of [["view", "app", ""], ["create", "app", ""], ["view", "record", ""], ["edit", "record", ""], ["view", "field", "*"], ["edit", "field", "*"]]) {
    await page.fill("input[name=app]", slug);
    await page.fill("input[name=role]", "employee");
    await page.selectOption("select[name=action]", action);
    await page.selectOption("select[name=scope]", scope);
    await page.fill("input[name=field]", field);
    if (scope === "record" || scope === "field") await page.check("input[name=own]"); else await page.uncheck("input[name=own]");
    const rows = page.locator(".card", { has: page.locator("h2", { hasText: "Policies" }) }).locator("tbody tr", { hasText: slug });
    const before = await rows.count();
    await page.click("button:has-text('Add policy')");
    await expect(rows).toHaveCount(before + 1);                                              // wait for the round trip
    await expect(page.locator(".error")).toHaveCount(0);
  }
  await login(page, "alice@acme.test");
  await page.goto(`/t/acme/a/${slug}`);
  await expect(page.locator("text=No records yet")).toBeVisible();                           // empty state
  await page.click("text=New Site Visit");
  await expect(page.locator("text=Form version 1")).toBeVisible();
  await page.fill("#f_title", "Plant tour");
  await page.click("button:has-text('Create')");
  await expect(page.getByTestId("v-title")).toHaveText("Plant tour");
});

test("invitation and operations view", async ({ page }) => {
  const email = `invitee-${Date.now()}@acme.test`;
  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin");
  await page.fill("input[aria-label='invite email']", email);
  await page.fill("input[aria-label='invite roles']", "employee");
  await page.click("button:has-text('Invite')");
  const link = (await page.getByTestId("invite-link").locator("code").textContent())!;
  await page.context().clearCookies();
  await page.goto(new URL(link).pathname);
  await page.fill("#name", "Invitee");
  await page.fill("#password", "invitee-password-1");
  await page.click("button:has-text('Join workspace')");
  await page.waitForURL(/\/login/);
  await page.fill("#email", email);
  await page.fill("#password", "invitee-password-1");
  await page.click("button[type=submit]");
  await page.waitForURL(/\/t\/acme/);
  await expect(page.locator("text=Expense Request")).toBeVisible();

  await login(page, "admin@acme.test");
  await page.goto("/t/acme/admin/ops");
  await expect(page.locator("h2", { hasText: "Delivery history" })).toBeVisible();
  await expect(page.locator("td", { hasText: "mark@acme.test" }).first()).toBeVisible();
});
