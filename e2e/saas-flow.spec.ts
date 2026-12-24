import { expect, test } from "@playwright/test";

import { createOrganization, signUp, simulateStripeCheckout, uniqueEmail } from "./helpers";

const AI_TIMEOUT = Number(process.env.E2E_AI_TIMEOUT_MS ?? 60_000);
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";

test.describe.configure({ mode: "serial" });

let orgUrl = "";

test("sign-up, upgrade through Stripe Checkout, then use the AI feature", async ({ page }) => {
  await test.step("sign up and create an organization", async () => {
    await signUp(page, uniqueEmail("e2e-owner"));
    const orgId = await createOrganization(page, "Northwind Studio");
    orgUrl = page.url();
    await expect(page.getByTestId("plan-badge")).toHaveText("Free");
    await simulateStripeCheckout(page, orgId, BASE_URL);
  });

  await test.step("write a note; the Free plan cannot summarize it", async () => {
    await page.getByLabel("Title").fill("Weekly product sync");
    await page
      .getByLabel("Note")
      .fill(
        "We agreed to ship the billing page on Friday and to move the mobile beta to January.\n" +
          "- Dana writes the release notes\n- Omar fixes the invoice e-mail template\n- Everyone tests checkout on staging",
      );
    await page.getByRole("button", { name: "Save note" }).click();
    await expect(page.getByRole("heading", { name: "Weekly product sync" })).toBeVisible();
    await expect(page.getByTestId("ai-usage")).toHaveText("AI summaries need the Pro plan.");
    await page.getByRole("button", { name: "Summarize with AI" }).click();
    await expect(page.getByTestId("summarize-form").getByRole("alert")).toContainText("Pro plan");
  });

  const noteUrl = page.url();

  await test.step("upgrade to Pro with Stripe Checkout", async () => {
    await page.getByRole("link", { name: "Billing" }).click();
    await page.getByRole("button", { name: "Upgrade to Pro" }).click();
    await expect(page).toHaveURL(/\/billing\?checkout=success$/);
    await expect(page.getByTestId("billing-plan")).toHaveText("Pro");
    await expect(page.getByTestId("subscription-status")).toHaveText("active");
    await expect(page.getByRole("button", { name: "Manage billing" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Upgrade to Pro" })).toBeHidden();
  });

  await test.step("summarize the note with AI", async () => {
    await page.goto(noteUrl);
    await expect(page.getByTestId("ai-usage")).toHaveText("0 of 100 AI requests used this month");
    await page.getByRole("button", { name: "Summarize with AI" }).click();
    await expect(page.getByTestId("ai-summary")).toBeVisible({ timeout: AI_TIMEOUT });
    await expect(page.getByTestId("summarize-form").getByRole("status")).toContainText("1 of 100 AI requests used this month");
    await expect(page.getByTestId("ai-summary").locator("li").first()).toBeVisible();
  });
});

test("another account cannot open the organization", async ({ page }) => {
  expect(orgUrl).not.toBe("");
  await signUp(page, uniqueEmail("e2e-outsider"));
  const response = await page.goto(orgUrl);
  expect(response?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Not found" })).toBeVisible();
});

test("signed-out visitors are sent to the login page", async ({ page }) => {
  await page.goto("/orgs/new");
  await expect(page).toHaveURL(/\/login\?next=%2Forgs%2Fnew$/);
});
