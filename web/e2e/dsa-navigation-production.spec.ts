import { expect, test } from "./fixtures/authenticated-test";
import { installV3API, CATEGORY } from "./helpers/dsa-v3";

// These checks require next start, the production taxonomy cache and real
// cookie verification against the local auth fixture on port 4160.
test("public taxonomy is reused across UUID and slug routes while preview remains private", async ({ authenticatedPage: page }) => {
  await page.request.post("http://127.0.0.1:4160/__fixture", { data: {} });
  await installV3API(page);
  for (const path of ["/dsa/arrays", "/dsa/graphs", `/dsa/${CATEGORY}`, "/dsa/arrays?preview=true", "/dsa/arrays?preview=true"]) {
    await page.goto(path);
    // loading.tsx streams before a UUID's canonical redirect completes.
    const name = path.includes("preview") ? "Arrays preview" : path.endsWith("graphs") ? "Graphs" : "Arrays";
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  const { requests } = await (await page.request.get("http://127.0.0.1:4160/__fixture")).json();
  const publicRequests = requests.filter((r: { preview: boolean }) => !r.preview);
  expect(publicRequests.length).toBeLessThanOrEqual(1);
  expect(publicRequests.every((r: { authenticated: boolean }) => !r.authenticated)).toBe(true);
  expect(requests.filter((r: { preview: boolean }) => r.preview).length).toBe(2);
  await page.goto("/dsa/arrays");
  await expect(page.getByRole("heading", { name: "Arrays", exact: true })).toBeVisible();
});

test("production middleware rejects a bypass cookie without an authenticated session", async ({ browser }) => {
  const context = await browser.newContext();
  await context.addCookies([{ name: "e2e-bypass-auth", value: "1", domain: "localhost", path: "/" }]);
  const page = await context.newPage();
  await page.goto("http://localhost:3100/dsa/arrays");
  await expect(page).toHaveURL(/\/login\?next=/);
  await context.close();
});
