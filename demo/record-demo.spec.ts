import { expect, test } from "@playwright/test";

import { PASSWORD, simulateStripeCheckout, uniqueEmail } from "../e2e/helpers";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";

test("record the README demo", async ({ page }) => {
  const pause = (ms: number) => page.waitForTimeout(ms);
  const type = async (label: string, text: string) => {
    await page.getByLabel(label).click();
    await page.getByLabel(label).pressSequentially(text, { delay: 25 });
  };

  await page.goto("/");
  await pause(1800);
  await page.getByRole("link", { name: "Create a free account" }).click();
  await type("E-mail", uniqueEmail("dana"));
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign up" }).click();
  await expect(page).toHaveURL(/\/orgs\/new$/);
  await type("Organization name", "Northwind Studio");
  await page.getByRole("button", { name: "Create organization" }).click();
  await expect(page).toHaveURL(/\/orgs\/[0-9a-f-]{36}$/);
  const orgId = page.url().split("/orgs/")[1]!;
  await simulateStripeCheckout(page, orgId, BASE_URL);

  await type("Title", "Weekly product sync");
  await page
    .getByLabel("Note")
    .fill(
      "We agreed to ship the new billing page on Friday and to move the mobile beta to January.\n" +
        "- Dana writes the release notes\n- Omar fixes the invoice e-mail template\n- Everyone tests checkout on staging before Thursday",
    );
  await pause(600);
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByRole("heading", { name: "Weekly product sync" })).toBeVisible();
  const noteUrl = page.url();
  await page.getByRole("button", { name: "Summarize with AI" }).click();
  await expect(page.getByTestId("summarize-form").getByRole("alert")).toBeVisible();
  await pause(2200);

  await page.getByRole("link", { name: "Billing" }).click();
  await pause(1200);
  await page.getByRole("button", { name: "Upgrade to Pro" }).click();
  await expect(page.getByTestId("billing-plan")).toHaveText("Pro");
  await pause(2200);

  await page.goto(noteUrl);
  await page.getByRole("button", { name: "Summarize with AI" }).click();
  await expect(page.getByTestId("ai-summary")).toBeVisible({ timeout: 10 * 60_000 });
  await pause(4000);
});
