import { expect, test } from "@playwright/test";
import { setupAuth } from "./helpers/auth";
import { createProfile } from "./helpers/factories";

test("the disabled feature flag hides navigation and both routes", async ({
  page,
}) => {
  test.slow();
  await setupAuth(page);
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: createProfile({ roles: ["admin"] }) }),
  );

  await page.goto("/dsa");
  await page.getByRole("button", { name: "Profile menu" }).click();
  await expect(page.getByRole("group", { name: "Account shortcuts" })).toBeVisible();
  await expect(
    page.getByRole("link", { name: "System Design", exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Admin", exact: true }),
  ).toBeVisible();

  await page.goto("/admin");
  await expect(
    page
      .getByRole("navigation", { name: "Admin navigation" })
      .getByRole("link", { name: "System Design", exact: true }),
  ).toHaveCount(0);

  await page.goto("/system-design");
  await expect(
    page.getByText("This page could not be found.", { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "System Design Problems" }),
  ).toHaveCount(0);

  await page.goto("/system-design/url-shortener");
  await expect(
    page.getByText("This page could not be found.", { exact: true }),
  ).toBeVisible();
  await expect(page.getByTestId("system-design-canvas")).toHaveCount(0);
});
