import { expect, test } from "@playwright/test";

import { emailLink, PASSWORD, uniqueEmail } from "./helpers";

// Needs a stack with AUTH_AUTOCONFIRM=false (see the CI workflow).
test.skip(process.env.E2E_CONFIRM_EMAIL !== "1", "runs only with e-mail confirmation switched on");

test("sign-up needs the e-mailed link and does not reveal registered addresses", async ({ page }) => {
  const email = uniqueEmail("e2e-confirm");
  const submit = async () => {
    await page.goto("/signup");
    await page.getByLabel("E-mail").fill(email);
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: "Sign up" }).click();
    await expect(page.getByRole("main").getByRole("status")).toContainText("Check your inbox to confirm your e-mail address");
  };
  await submit();
  await submit();

  await page.goto(await emailLink(email));
  await page.getByRole("button", { name: "Confirm e-mail" }).click();
  await expect(page).toHaveURL(/\/orgs\/new$/);

  // The address now belongs to a confirmed account; signing up again looks exactly the same.
  await page.context().clearCookies();
  await submit();
});
