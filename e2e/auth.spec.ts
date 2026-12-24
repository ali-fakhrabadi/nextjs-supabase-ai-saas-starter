import { expect, test } from "@playwright/test";

import { createOrganization, emailLink, PASSWORD, signUp, uniqueEmail } from "./helpers";

test("a forgotten password is replaced through the e-mailed link", async ({ page, browser, baseURL }) => {
  const email = uniqueEmail("e2e-forgot");
  const newPassword = `${PASSWORD}-new`;
  await signUp(page, email);

  const other = await browser.newContext({ baseURL });
  const visitor = await other.newPage();
  await visitor.goto("/login");
  await visitor.getByRole("link", { name: "Forgot your password?" }).click();
  await expect(visitor).toHaveURL(/\/forgot-password$/);
  await visitor.getByLabel("E-mail").fill(email);
  await visitor.getByRole("button", { name: "Send link" }).click();
  await expect(visitor.getByRole("status")).toContainText("If an account uses this address");

  const link = await emailLink(email);
  await visitor.goto(link);
  await visitor.getByRole("button", { name: "Continue" }).click();
  await expect(visitor).toHaveURL(/\/reset-password$/);
  await visitor.getByLabel("Password").fill(newPassword);
  await visitor.getByRole("button", { name: "Save password" }).click();
  await expect(visitor).toHaveURL(/\/orgs\/new$/);

  await test.step("the link works once", async () => {
    await visitor.goto(link);
    await visitor.getByRole("button", { name: "Continue" }).click();
    await expect(visitor.getByRole("main").getByRole("alert")).toContainText("invalid or has expired");
  });

  await test.step("the first browser is signed out and only the new password works", async () => {
    await page.goto("/orgs/new");
    await expect(page).toHaveURL(/\/login/);
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("Wrong e-mail or password");
    // The form keeps what was typed after an error.
    await expect(page.getByLabel("E-mail")).toHaveValue(email);
    await page.getByLabel("Password").fill(newPassword);
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page).toHaveURL(/\/orgs\/new$/);
  });
  await other.close();
});

test("the reset pages give nothing away", async ({ page }) => {
  await page.goto("/forgot-password");
  await page.getByLabel("E-mail").fill(uniqueEmail("e2e-nobody"));
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(page.getByRole("status")).toContainText("If an account uses this address");

  // A normal session is not enough to change the password.
  await signUp(page, uniqueEmail("e2e-session"));
  await page.goto("/reset-password");
  await expect(page.getByRole("link", { name: "Request a new link" })).toBeVisible();
  await expect(page.getByLabel("Password")).toBeHidden();
});

test("the session cookie is hidden from scripts and lasts at most 30 days", async ({ page, context }) => {
  await signUp(page, uniqueEmail("e2e-cookie"));
  const cookies = (await context.cookies()).filter((c) => c.name.startsWith("sb-"));
  expect(cookies.length).toBeGreaterThan(0);
  for (const cookie of cookies) {
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
    expect(cookie.expires - Date.now() / 1000).toBeLessThanOrEqual(30 * 86_400 + 60);
  }
  expect(await page.evaluate(() => document.cookie)).not.toContain("sb-");
});

test("members and notes: roles, refusals and form resets", async ({ page, browser, baseURL }) => {
  await signUp(page, uniqueEmail("e2e-boss"));
  const orgId = await createOrganization(page, "Harbor Works");
  const memberEmail = uniqueEmail("e2e-mate");

  await page.getByLabel("Title").fill("Owner note");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("heading", { name: "Owner note" })).toBeVisible();
  const noteUrl = page.url();
  await expect(page.getByRole("button", { name: "Delete note" })).toBeVisible();

  await page.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("E-mail").fill(memberEmail);
  await page.getByRole("button", { name: "Create invitation" }).click();
  const invite = await page.getByLabel("Invitation link").inputValue();
  // After a success the form is empty again.
  await expect(page.getByLabel("E-mail")).toHaveValue("");

  const context = await browser.newContext({ baseURL });
  const mate = await context.newPage();
  await signUp(mate, memberEmail);
  await mate.goto(invite);
  await mate.getByRole("button", { name: "Accept invitation" }).click();
  await expect(mate).toHaveURL(new RegExp(`/orgs/${orgId}$`));
  await mate.goto(noteUrl);
  await expect(mate.getByRole("heading", { name: "Owner note" })).toBeVisible();
  await expect(mate.getByRole("button", { name: "Delete note" })).toBeHidden();

  await page.reload();
  const row = page.getByTestId("member-list").getByRole("listitem").filter({ hasText: memberEmail });
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(row).toHaveCount(0);
  expect((await mate.goto(noteUrl))?.status()).toBe(404);
  await context.close();

  await page.goto(noteUrl);
  await page.getByRole("button", { name: "Delete note" }).click();
  await expect(page).toHaveURL(new RegExp(`/orgs/${orgId}$`));
  await expect(page.getByText("No notes yet.")).toBeVisible();
});
