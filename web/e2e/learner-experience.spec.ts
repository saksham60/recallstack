import { test, expect } from "@playwright/test";
import { briefs, jobs, engineering } from "../src/features/experience/sources";
import { initial, grid, replay } from "../src/features/experience/labs";

test("sources tolerate partial outages, refuse unsafe and stale links and deduplicate", () => {
  const now = Date.now();
  const dev = {
    id: 1,
    cover_image: "https://media.example.org/code.webp",
    social_image: "https://media.example.org/share.png",
    title: "How a cache handles hot keys",
    user: { name: "Ada" },
    url: "https://dev.to/ada/test",
    published_at: new Date(now - 2000).toISOString(),
  };
  expect(briefs([dev], undefined, now)[0]).toMatchObject({
    imageUrl: dev.cover_image,
    socialImageUrl: dev.social_image,
  });
  expect(
    briefs(
      [
        dev,
        dev,
        { ...dev, id: 2, title: "JavaScript code", url: "javascript:alert(1)" },
        {
          ...dev,
          id: 3,
          title: "Cloud",
          url: "https://dev.to/b",
          published_at: "2020-01-01",
        },
      ],
      undefined,
      now,
    ).map((b) => b.id),
  ).toEqual(["dev-1"]);
  expect(
    jobs(
      {
        jobs: [
          {
            id: 1,
            url: "https://remotive.com.bad.example",
            company_name: "Acme",
            title: "Developer",
            candidate_required_location: "Remote",
            publication_date: dev.published_at,
          },
        ],
      },
      now,
    ),
  ).toEqual([]);
  const job = {
    title: "Engineer",
    companyName: "Acme",
    pubDate: now / 1000,
    expiryDate: now / 1000 + 60,
    applicationLink: "https://himalayas.app/example",
    guid: "1",
  };
  expect(
    engineering({ jobs: [job, { ...job, expiryDate: 0 }] }, now),
  ).toHaveLength(1);
});
test("interactive labs match the server's synchronous update and eviction rules", () => {
  expect(replay(initial, true).at(-1)?.evicted).toBe("B");
  expect(replay(initial, false).at(-1)?.evicted).toBe("A");
  expect(grid({ ...initial, steps: 5 }).values[0]).toBe(0);
  expect(grid({ ...initial, steps: 6 }).values[0]).toBeCloseTo(0.9 ** 5);
});
test("guest can read, save and revisit a story, then step through a lab", async ({
  page,
}) => {
  await page.route("**/api/explore/news", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "dev-1",
            title: "Learn about inference",
            kind: "public",
            tags: ["ai"],
            source: "DEV",
            url: "https://dev.to/test",
            publishedAt: new Date().toISOString(),
            summary: "Two GPUs",
          },
        ],
      },
    }),
  );
  await page.goto("/feed");
  await expect(
    page.getByRole("heading", { name: "Learn about inference" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Next slide" }).click();
  await expect(page.getByText("Two GPUs")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("link", { name: "Saved", exact: true }).click();
  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Learn about inference" }),
  ).toBeVisible();
  await page.getByText("Try in Learn").click();
  await expect(
    page.getByRole("heading", { name: "How an LLM remembers earlier words" }),
  ).toBeVisible();
  await page.goto("/learn?lab=gridworld");
  await page.getByText("Step Bellman update").click();
  await expect(page.getByText("Step 2", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Save on device" }).click();
  await page.reload();
  await expect(page.getByText("Step 2", { exact: true })).toBeVisible();
});
test("a role is only marked applied after the learner confirms", async ({
  page,
}) => {
  await page.route("**/api/explore/jobs", (r) =>
    r.fulfill({
      json: {
        items: [
          {
            id: "remotive-2",
            title: "Cloud engineer",
            employer: "Acme",
            locationText: "Worldwide",
            available: true,
            sourceUrl: "https://remotive.com/example",
          },
        ],
      },
    }),
  );
  await page
    .context()
    .route("https://remotive.com/**", (r) => r.fulfill({ body: "Employer" }));
  await page.goto("/jobs");
  await page.getByText("View & apply").click();
  await page.getByText("Applications", { exact: true }).click();
  await expect(page.getByText("Opened", { exact: true })).toBeVisible();
  await page.getByText("I submitted my application").click();
  await expect(page.getByText("Applied", { exact: true })).toBeVisible();
});

test("the feed displays real media without clipping, and falls back if it is absent", async ({page}) => {
  await page.route("**/api/explore/news", route => route.fulfill({json:{ items: [1, 2].map(n => ({
    id: "hn-" + n, kind: "public", url: "https://example.org/" + n, tags: ["architecture"],
    title: "Cache report " + n, source: "Test journal", summary: "Latency fell after adding a cache.",
    publishedAt: new Date().toISOString(),
  })) }}));
  await page.route("**/api/explore/covers/hn-1.webp", route => route.fulfill({
    contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630"><rect width="1200" height="630" fill="white"/></svg>',
  }));
  await page.route("**/api/explore/covers/hn-2.webp", route => route.fulfill({status:204}));
  await page.goto("/feed");
  const first = page.getByRole("article", { name: "Cache report 1" });
  const figure = first.locator('.rs-article-image[data-state="ready"] img');
  await expect(figure).toBeVisible();
  await expect(figure).toHaveCSS("object-fit", "contain");
  await expect(figure).toHaveAttribute("referrerpolicy", "no-referrer");
  await first.getByRole("button", {name:"Next slide"}).click();
  await expect(first.getByText("Latency fell after adding a cache.")).toBeVisible();
  const second = page.getByRole("article", { name: "Cache report 2" });
  await second.scrollIntoViewIfNeeded();
  await expect(second.locator(".rs-article-image")).toHaveCount(0);
  await expect(second.getByRole("heading")).toBeVisible();
});
