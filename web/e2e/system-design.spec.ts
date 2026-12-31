import { readFile } from "node:fs/promises";
import { test as base, expect, type Page } from "@playwright/test";
import { test } from "./fixtures/authenticated-test";
import { createProfile } from "./helpers/factories";
import { canAccessSystemDesign } from "../src/features/system-design/access";
import { SYSTEM_DESIGN_PROBLEMS } from "../src/features/system-design/data/system-design-problems";
import { LocalStorageSystemDesignRepository } from "../src/features/system-design/repository/LocalStorageSystemDesignRepository";
import type {
  SystemDesignDocument,
  SystemDesignEdge,
  SystemDesignNode,
} from "../src/features/system-design/types/system-design.types";
import { SYSTEM_DESIGN_SCHEMA_VERSION } from "../src/features/system-design/types/system-design.types";

async function mockProfile(page: Page, roles: string[] = ["admin"]) {
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({ json: createProfile({ roles }) }),
  );
}

function createDocument({
  problemId,
  title,
  status,
  nodeCount,
  updatedAt,
  withEdge,
}: {
  problemId: string;
  title: string;
  status: SystemDesignDocument["status"];
  nodeCount: number;
  updatedAt: string;
  withEdge?: boolean;
}): SystemDesignDocument {
  const rootDiagramId = `${problemId}-diagram`;
  const nodes: SystemDesignNode[] = Array.from(
    { length: nodeCount },
    (_, index) => ({
      id: `${problemId}-node-${index + 1}`,
      type: index === 0 ? "user" : "service",
      x: 80 + index * 220,
      y: 100,
      width: index === 0 ? 140 : 160,
      height: index === 0 ? 80 : 88,
      label: index === 0 ? "User" : "Service",
      layer: index,
      locked: false,
      visible: true,
    }),
  );

  return {
    schemaVersion: SYSTEM_DESIGN_SCHEMA_VERSION,
    id: `${problemId}-document`,
    problemId,
    title,
    status,
    rootDiagramId,
    diagrams: {
      [rootDiagramId]: {
        id: rootDiagramId,
        name: title,
        nodes,
        edges:
          (withEdge ?? nodes.length > 1)
            ? [
                {
                  id: `${problemId}-edge-1`,
                  sourceNodeId: nodes[0].id,
                  targetNodeId: nodes[1].id,
                  sourcePort: "right",
                  targetPort: "left",
                  type: "request",
                  protocol: "HTTPS",
                  routing: "straight",
                },
              ]
            : [],
        viewport: { x: 0, y: 0, zoom: 1 },
      },
    },
    createdAt: "2026-07-20T08:00:00.000Z",
    updatedAt,
  };
}

function rootDiagram(document: SystemDesignDocument | null | undefined) {
  return document?.diagrams[document.rootDiagramId];
}

function createPerformanceFixture(): SystemDesignDocument {
  const document = createDocument({
    problemId: "url-shortener",
    title: "URL Shortener",
    status: "in_progress",
    nodeCount: 0,
    withEdge: false,
    updatedAt: "2026-07-29T08:00:00.000Z",
  });
  const nodeTypes: readonly SystemDesignNode["type"][] = [
    "user",
    "web_app",
    "cdn",
    "api_gateway",
    "service",
    "cache",
    "sql_database",
    "object_storage",
    "message_queue",
    "event_stream",
  ];
  const nodes: SystemDesignNode[] = Array.from(
    { length: 100 },
    (_, index) => ({
      id: `perf-node-${index}`,
      type: nodeTypes[index % nodeTypes.length],
      x: 64 + (index % 10) * 216,
      y: 64 + Math.floor(index / 10) * 132,
      width: 160,
      height: 88,
      label: `Component ${index + 1}`,
      layer: index,
      locked: false,
      visible: true,
    }),
  );
  const ringEdges: SystemDesignEdge[] = nodes.map((node, index) => ({
    id: `perf-ring-edge-${index}`,
    sourceNodeId: node.id,
    targetNodeId: nodes[(index + 1) % nodes.length].id,
    sourcePort: "right",
    targetPort: "left",
    type: "request",
    routing: "straight",
  }));
  const crossEdges: SystemDesignEdge[] = Array.from(
    { length: 50 },
    (_, index) => ({
      id: `perf-cross-edge-${index}`,
      sourceNodeId: nodes[index].id,
      targetNodeId: nodes[(index + 5) % nodes.length].id,
      sourcePort: "bottom",
      targetPort: "top",
      type: "async",
      routing: "curved",
    }),
  );
  const diagram = rootDiagram(document)!;
  return {
    ...document,
    diagrams: {
      ...document.diagrams,
      [document.rootDiagramId]: {
        ...diagram,
        nodes,
        edges: [...ringEdges, ...crossEdges],
      },
    },
  };
}

const savedDocuments = [
  createDocument({
    problemId: "url-shortener",
    title: "URL Shortener",
    status: "completed",
    nodeCount: 2,
    updatedAt: "2026-07-28T12:30:00.000Z",
  }),
  createDocument({
    problemId: "distributed-rate-limiter",
    title: "Distributed Rate Limiter",
    status: "in_progress",
    nodeCount: 1,
    updatedAt: "2026-07-27T10:15:00.000Z",
  }),
] satisfies readonly SystemDesignDocument[];

async function seedDocuments(
  page: Page,
  documents: readonly SystemDesignDocument[] = savedDocuments,
) {
  const entries = documents.map((document) => ({
    key: LocalStorageSystemDesignRepository.storageKey(document.problemId!),
    value: JSON.stringify(document),
  }));

  await page.addInitScript((seedEntries) => {
    for (const entry of seedEntries) {
      window.localStorage.setItem(entry.key, entry.value);
    }
  }, entries);
}

async function openDashboard(page: Page, roles: string[] = ["admin"]) {
  await mockProfile(page, roles);
  await page.goto("/system-design");
}

async function openEditor(
  page: Page,
  problemId = "url-shortener",
  roles: string[] = ["admin"],
) {
  await mockProfile(page, roles);
  await page.goto(`/system-design/${problemId}`);
  await expect(page.getByTestId("system-design-canvas")).toBeVisible();
}

async function openComponentPalette(page: Page) {
  await page.getByRole("button", { name: "Open component library" }).click();
  await expect(page.getByLabel("System design component palette")).toBeVisible();
}

async function expectEditorCounts(
  page: Page,
  {
    nodes,
    connections,
    selected,
  }: { nodes: number; connections: number; selected: number },
) {
  const status = page.getByLabel("Diagram status");
  await expect(status).toContainText(new RegExp(`Nodes\\s+${nodes}`));
  await expect(status).toContainText(
    new RegExp(`Connections\\s+${connections}`),
  );
  await expect(status).toContainText(
    new RegExp(`Selected\\s+${selected}`),
  );
}

async function readStoredDocument(
  page: Page,
  problemId = "url-shortener",
): Promise<SystemDesignDocument | null> {
  const key = LocalStorageSystemDesignRepository.storageKey(problemId);
  return page.evaluate((storageKey) => {
    const serialized = window.localStorage.getItem(storageKey);
    return serialized
      ? (JSON.parse(serialized) as SystemDesignDocument)
      : null;
  }, key);
}

async function saveFromToolbar(page: Page) {
  const saveButton = page.getByRole("button", {
    name: /^(Save|Retry save|Saving locally|Saved locally)$/,
  });
  await expect(saveButton).toBeEnabled();
  await saveButton.click();
  await expect(saveButton).toContainText("Saved locally");
}

async function openEditorOverflow(page: Page) {
  await page.locator('summary[aria-label="More editor actions"]').click();
}

async function canvasPoint(
  page: Page,
  worldX: number,
  worldY: number,
): Promise<{ x: number; y: number }> {
  const bounds = await page.getByTestId("system-design-canvas").boundingBox();
  if (!bounds) throw new Error("The system-design canvas is not visible.");
  return { x: bounds.x + worldX, y: bounds.y + worldY };
}

function problemsRegion(page: Page) {
  return page.getByRole("region", { name: "System-design problems" });
}

function problemFilters(page: Page) {
  return page.getByRole("region", { name: "Problem filters" });
}

const problemCount = SYSTEM_DESIGN_PROBLEMS.length;

async function clearFilters(page: Page) {
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await expect(
    page.getByText(`Showing ${problemCount} of ${problemCount} problems`),
  ).toBeVisible();
}

test.describe("System Design access", () => {
  base("redirects unauthenticated visitors away from both feature routes", async ({
    page,
  }) => {
    await page.goto("/system-design");
    await expect(page).toHaveURL(/\/login(?:[/?#]|$)/);
    await expect(
      page.getByRole("heading", { name: "System Design Problems" }),
    ).toHaveCount(0);

    await page.goto("/system-design/url-shortener");
    await expect(page).toHaveURL(/\/login(?:[/?#]|$)/);
    await expect(page.getByTestId("system-design-canvas")).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "URL Shortener", level: 1 }),
    ).toHaveCount(0);
  });

  test("uses the feature policy without restricting user roles", () => {
    expect(canAccessSystemDesign(["admin"], true)).toBe(true);
    expect(canAccessSystemDesign(["admin"], false)).toBe(false);
    expect(canAccessSystemDesign([], true)).toBe(true);
    expect(canAccessSystemDesign(["learner"], true)).toBe(true);
    expect(canAccessSystemDesign(undefined, true)).toBe(true);
  });

  test("shows enabled navigation and dashboard to an admin", async ({
    authenticatedPage: page,
  }) => {
    await mockProfile(page);
    await page.goto("/dsa");
    await page.getByRole("button", { name: "Profile menu" }).click();
    await expect(page.getByRole("link", { name: "Admin", exact: true })).toBeVisible();
    const globalSystemDesignLink = page.getByRole("link", {
      name: "System Design",
      exact: true,
    });
    await expect(globalSystemDesignLink).toBeVisible();
    await expect(globalSystemDesignLink).toHaveAttribute(
      "href",
      "/system-design",
    );

    await openDashboard(page);

    await expect(
      page.getByRole("heading", { name: "System Design Problems" }),
    ).toBeVisible();
    await expect(
      page.getByText(
        "Practice designing scalable systems with an architecture-aware diagram editor.",
      ),
    ).toBeVisible();
  });

  test("shows navigation, problems, and the editor to a non-admin learner", async ({
    authenticatedPage: page,
  }) => {
    await mockProfile(page, ["learner"]);

    await page.goto("/dsa");
    await page.getByRole("button", { name: "Profile menu" }).click();
    await expect(page.getByRole("group", { name: "Account shortcuts" })).toBeVisible();
    const link = page.getByRole("link", {
      name: "System Design",
      exact: true,
    });
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/system-design");
    await expect(
      page.getByRole("link", { name: "Admin", exact: true }),
    ).toHaveCount(0);

    await link.click();
    await expect(page).toHaveURL(/\/system-design$/);
    await expect(
      page.getByRole("heading", { name: "System Design Problems" }),
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Open Editor" }).first(),
    ).toBeVisible();

    await page.goto("/system-design/url-shortener");
    await expect(page.getByTestId("system-design-canvas")).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "URL Shortener", level: 1 }),
    ).toBeVisible();
  });
});

test.describe("System Design problems dashboard", () => {
  test("offers the standalone Canvas entry", async ({
    authenticatedPage: page,
  }) => {
    await openDashboard(page);
    const canvasLink = page.getByRole("link", { name: "Canvas", exact: true });
    await expect(canvasLink).toHaveAttribute("href", "/system-design/canvas");
  });

  test("renders the complete problem catalog and editor actions", async ({
    authenticatedPage: page,
  }) => {
    await openDashboard(page);

    const problems = problemsRegion(page);
    await expect(problems.getByRole("article")).toHaveCount(problemCount);
    await expect(
      problems.getByRole("link", { name: "Open Editor" }),
    ).toHaveCount(problemCount);
    await expect(
      page.getByText(`Showing ${problemCount} of ${problemCount} problems`),
    ).toBeVisible();
  });

  test("filters by search, category, difficulty, and saved status", async ({
    authenticatedPage: page,
  }) => {
    await seedDocuments(page);
    await openDashboard(page);

    const filters = problemFilters(page);
    await filters
      .getByRole("textbox", { name: "Search", exact: true })
      .fill("autocomplete");
    await expect(
      page.getByText(`Showing 1 of ${problemCount} problems`),
    ).toBeVisible();
    await expect(problemsRegion(page).getByRole("article")).toHaveCount(1);
    await expect(
      page.getByRole("heading", { name: "Search Autocomplete" }),
    ).toBeVisible();

    await clearFilters(page);
    await filters.getByRole("combobox", { name: "Category" }).selectOption(
      "Infrastructure",
    );
    await expect(
      page.getByText(`Showing 3 of ${problemCount} problems`),
    ).toBeVisible();
    await expect(problemsRegion(page).getByRole("article")).toHaveCount(3);
    await expect(
      page.getByRole("heading", { name: "Distributed Rate Limiter" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Distributed Cache" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Distributed Job Scheduler" }),
    ).toBeVisible();

    await clearFilters(page);
    await filters
      .getByRole("combobox", { name: "Difficulty" })
      .selectOption("medium");
    const mediumCount = SYSTEM_DESIGN_PROBLEMS.filter(
      (problem) => problem.difficulty === "medium",
    ).length;
    await expect(
      page.getByText(`Showing ${mediumCount} of ${problemCount} problems`),
    ).toBeVisible();
    await expect(problemsRegion(page).getByRole("article")).toHaveCount(
      mediumCount,
    );

    await clearFilters(page);
    const statusFilter = filters.getByRole("combobox", { name: "Status" });
    await statusFilter.selectOption("completed");
    await expect(
      page.getByText(`Showing 1 of ${problemCount} problems`),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "URL Shortener" }),
    ).toBeVisible();

    await statusFilter.selectOption("in_progress");
    await expect(
      page.getByText(`Showing 1 of ${problemCount} problems`),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Distributed Rate Limiter" }),
    ).toBeVisible();

    await statusFilter.selectOption("not_started");
    await expect(
      page.getByText(`Showing ${problemCount - 2} of ${problemCount} problems`),
    ).toBeVisible();
    await expect(problemsRegion(page).getByRole("article")).toHaveCount(
      problemCount - 2,
    );
  });

  test("derives metrics, statuses, and node counts from locally saved documents", async ({
    authenticatedPage: page,
  }) => {
    await seedDocuments(page);
    await openDashboard(page);

    const metrics = page.getByRole("region", {
      name: "System-design problem metrics",
    });
    await expect(
      metrics.getByText("Total problems", { exact: true }).locator(".."),
    ).toContainText(String(problemCount));
    await expect(
      metrics.getByText("Practice problems", { exact: true }).locator(".."),
    ).toContainText(String(problemCount));
    await expect(
      metrics.getByText("Diagrams started", { exact: true }).locator(".."),
    ).toContainText("2");
    await expect(
      metrics.getByText("Completed diagrams", { exact: true }).locator(".."),
    ).toContainText("1");

    const urlShortener = problemsRegion(page)
      .getByRole("article")
      .filter({ hasText: "URL Shortener" });
    await expect(
      urlShortener.getByText("Completed", { exact: true }),
    ).toBeVisible();
    await expect(
      urlShortener.getByText("Saved nodes", { exact: true }).locator(".."),
    ).toContainText("2");
    await expect(
      urlShortener.getByText("Not yet", { exact: true }),
    ).toHaveCount(0);

    const rateLimiter = problemsRegion(page)
      .getByRole("article")
      .filter({ hasText: "Distributed Rate Limiter" });
    await expect(
      rateLimiter.getByText("In progress", { exact: true }),
    ).toBeVisible();
    await expect(
      rateLimiter.getByText("Saved nodes", { exact: true }).locator(".."),
    ).toContainText("1");
  });

  test("opens the editor route for the selected problem", async ({
    authenticatedPage: page,
  }) => {
    await openDashboard(page);

    const urlShortener = problemsRegion(page)
      .getByRole("article")
      .filter({ hasText: "URL Shortener" });
    await urlShortener
      .getByRole("link", { name: "Open Editor" })
      .click();

    await expect(page).toHaveURL(/\/system-design\/url-shortener$/);
  });

  test("renders the normal 404 experience for an unknown problem", async ({
    authenticatedPage: page,
  }) => {
    await mockProfile(page);
    await page.goto("/system-design/not-a-real-problem");

    await expect(
      page.getByText("This page could not be found.", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByTestId("system-design-canvas"),
    ).toHaveCount(0);
  });
});

test.describe("Standalone System Design Canvas", () => {
  test("loads the shared editor without learning-problem UI", async ({
    authenticatedPage: page,
  }) => {
    await mockProfile(page);
    await page.goto("/system-design/canvas");

    await expect(page.getByTestId("system-design-canvas")).toBeVisible();
    await expect(
      page.getByLabel("System design editor toolbar"),
    ).toBeVisible();
    await expect(page.getByLabel("System design component palette")).toHaveCount(0);
    await page.getByRole("button", { name: "Open component library" }).click();
    await expect(page.getByLabel("System design component palette")).toBeVisible();
    await expect(page.getByRole("button", { name: "Draw tool" })).toBeVisible();
    const drawTool = page.getByRole("button", { name: "Draw tool" });
    const selectTool = page.getByRole("button", { name: "Select tool" });
    await drawTool.click();
    await expect(drawTool).toHaveAttribute("aria-pressed", "true");
    await drawTool.click();
    await expect(selectTool).toHaveAttribute("aria-pressed", "true");
    await drawTool.click();
    await page.keyboard.press("Escape");
    await expect(selectTool).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("button", { name: "Add User" })).toBeVisible();
    await expect(page.getByRole("tab", { name: "Problem" })).toHaveCount(0);
    await expect(page.getByText("Functional requirements")).toHaveCount(0);
    await expect(page.getByText("Scale assumptions")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Mark complete" }),
    ).toHaveCount(0);
  });

  test("draws after pan and zoom as one undoable node", async ({
    authenticatedPage: page,
  }) => {
    await mockProfile(page);
    await page.goto("/system-design/canvas");
    const canvas = page.getByTestId("system-design-canvas");
    await expect(canvas).toBeVisible();
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Standalone canvas is not visible.");

    await page.getByRole("button", { name: "Pan tool" }).click();
    await page.mouse.move(bounds.x + 180, bounds.y + 180);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 260, bounds.y + 230, { steps: 5 });
    await page.mouse.up();
    await page.getByRole("button", { name: "Zoom in" }).click();

    const viewport = {
      x: Number(await canvas.getAttribute("data-viewport-x")),
      y: Number(await canvas.getAttribute("data-viewport-y")),
      zoom: Number(await canvas.getAttribute("data-viewport-zoom")),
    };
    await page.getByRole("button", { name: "Draw tool" }).click();
    await expect(canvas).toHaveAttribute("data-active-tool", "draw");
    const start = { x: bounds.x + 150, y: bounds.y + 170 };
    const end = { x: bounds.x + 270, y: bounds.y + 245 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 12 });
    await page.mouse.up();

    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });
    const expectedX = Math.round((150 - viewport.x) / viewport.zoom - 3);
    const expectedY = Math.round((170 - viewport.y) / viewport.zoom - 3);
    await page.getByRole("button", { name: "Expand inspector" }).click();
    await expect(page.getByLabel("X", { exact: true })).toHaveValue(
      String(expectedX),
    );
    await expect(page.getByLabel("Y", { exact: true })).toHaveValue(
      String(expectedY),
    );
    await expect(page.getByText("Freehand stroke", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Freehand stroke color")).toBeVisible();
    await expect(page.getByLabel("Freehand thickness")).toHaveValue("3");
    await expect(page.getByLabel("Freehand opacity")).toHaveValue("1");
    await expect(page.getByLabel("Freehand animation mode")).toHaveValue(
      "moving_dash",
    );
    await page.getByLabel("Freehand line style").selectOption("dotted");
    await expect(page.getByLabel("Freehand line style")).toHaveValue("dotted");

    await page.getByRole("button", { name: "Undo" }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });
    await page.getByRole("button", { name: "Undo" }).click();
    await expectEditorCounts(page, {
      nodes: 0,
      connections: 0,
      selected: 0,
    });
    await page.getByRole("button", { name: "Redo" }).click();
    await page.getByRole("button", { name: "Redo" }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });
    await page.getByRole("button", { name: "Open component library" }).click();
    await page.getByRole("button", { name: "Add User" }).click();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });
  });

  test("keeps the editor available at an iPad-sized viewport", async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await mockProfile(page);
    await page.goto("/system-design/canvas");
    await expect(page.getByTestId("system-design-canvas")).toBeVisible();
    await expect(
      page.getByText("The system-design editor needs a tablet-sized screen."),
    ).not.toBeVisible();
  });
});

test.describe("System Design editor", () => {
  test("shows the complete problem brief, quick help, and keyboard shortcuts when nothing is selected", async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    const problem = SYSTEM_DESIGN_PROBLEMS.find(
      (candidate) => candidate.id === "url-shortener",
    )!;
    const inspector = page.getByTestId("system-design-empty-inspector");

    await expect(
      inspector.getByRole("heading", { name: problem.title }),
    ).toBeVisible();
    await expect(inspector).toContainText(problem.summary);

    const requirements = inspector.getByRole("region", {
      name: "Functional requirements",
    });
    await expect(requirements.getByRole("listitem")).toHaveCount(
      problem.requirements.length,
    );
    for (const requirement of problem.requirements) {
      await expect(requirements).toContainText(requirement);
    }

    const assumptions = inspector.getByRole("region", {
      name: "Scale assumptions",
    });
    await expect(assumptions.getByRole("listitem")).toHaveCount(
      problem.scaleAssumptions.length,
    );
    for (const assumption of problem.scaleAssumptions) {
      await expect(assumptions).toContainText(assumption);
    }

    await expect(
      inspector.getByRole("region", { name: "Quick help" }),
    ).toContainText("Double-click an expandable module to drill down.");
    const shortcuts = inspector.getByRole("region", {
      name: "Keyboard shortcuts",
    });
    await expect(shortcuts).toContainText("Paste into focused canvas");
    await expect(shortcuts).toContainText("Hold Space + drag");
    await expect(shortcuts).toContainText("Open selected module");
    await expect(shortcuts).toContainText("Return to parent");
    await expect(inspector).not.toContainText("Press ?");
  });

  test("uses the native clipboard for text, typed fragments, and safe image assets", async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    const canvas = page.getByTestId("system-design-canvas");
    await canvas.focus();

    await canvas.evaluate((element) => {
      const data = new DataTransfer();
      data.setData("text/plain", "First line\nSecond line");
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    });
    const editor = page.getByTestId("system-design-inline-text-input");
    await expect(editor).toHaveValue("First line\nSecond line");
    await editor.press("Control+Enter");
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });
    const textFormatting = page.getByRole("toolbar", {
      name: "Selected text formatting",
    });
    await expect(textFormatting).toBeVisible();
    await textFormatting
      .getByRole("combobox", { name: "Text font" })
      .selectOption("Georgia");
    await textFormatting
      .getByRole("combobox", { name: "Text size" })
      .selectOption("20");
    await textFormatting.getByRole("button", { name: "Bold text" }).click();
    await textFormatting
      .getByRole("combobox", { name: "Text alignment" })
      .selectOption("center");

    const fragment = await canvas.evaluate((element) => {
      const data = new DataTransfer();
      element.dispatchEvent(
        new ClipboardEvent("copy", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
      return data.getData(
        "application/x-recallstack-system-design-fragment+json",
      );
    });
    expect(fragment).toContain("recallstack/system-design-fragment");
    await canvas.evaluate((element, serialized) => {
      const data = new DataTransfer();
      data.setData(
        "application/x-recallstack-system-design-fragment+json",
        serialized,
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    }, fragment);
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });

    await canvas.focus();
    await canvas.evaluate((element) => {
      const data = new DataTransfer();
      data.setData(
        "text/plain",
        '<svg viewBox="0 0 48 24"><script>alert(1)</script><rect width="48" height="24" fill="#a78bfa"/></svg>',
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: data,
        }),
      );
    });
    await expectEditorCounts(page, {
      nodes: 3,
      connections: 0,
      selected: 1,
    });
    await saveFromToolbar(page);
    const stored = await readStoredDocument(page);
    const nodes = rootDiagram(stored)!.nodes;
    expect(new Set(nodes.map((node) => node.id)).size).toBe(3);
    const textNodes = nodes.filter((node) => node.type === "text");
    expect(textNodes).toHaveLength(2);
    expect(
      textNodes.every(
        (node) =>
          node.textStyle?.fontFamily === "Georgia" &&
          node.textStyle.fontSize === 20 &&
          node.textStyle.fontWeight === "bold" &&
          node.textStyle.align === "center",
      ),
    ).toBe(true);
    const imageNode = nodes.find((node) => node.type === "image");
    expect(imageNode?.asset).toMatchObject({
      kind: "svg",
      intrinsicWidth: 48,
      intrinsicHeight: 24,
    });
    expect(imageNode).toMatchObject({ label: "", width: 144, height: 72 });
    expect(imageNode?.asset?.kind === "svg" ? imageNode.asset.svg : "").not.toContain(
      "script",
    );
  });

  test("filters the palette, exposes component guidance, remembers recent use, and supports drag-to-canvas", async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    await openComponentPalette(page);
    const palette = page.getByLabel("System design component palette");
    const networking = page.getByTestId(
      "system-design-palette-category-networking",
    );
    const compute = page.getByTestId("system-design-palette-category-compute");

    await expect(networking).toHaveAttribute("open", "");
    await expect(compute).not.toHaveAttribute("open", "");
    await palette
      .getByRole("searchbox", { name: "Search components" })
      .fill("authentication and policies");

    const gateway = networking.getByRole("button", {
      name: "Add API Gateway",
    });
    await expect(gateway).toBeVisible();
    await expect(gateway).toHaveAccessibleDescription(
      /routing, authentication, and policies/i,
    );
    await expect(
      palette.getByRole("button", { name: "Add Service", exact: true }),
    ).toHaveCount(0);

    await gateway.click();
    const recent = palette.getByRole("region", {
      name: "Recently used components",
    });
    await expect(recent).toBeVisible();
    await expect(
      recent.getByRole("button", { name: "Add API Gateway" }),
    ).toBeVisible();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });

    await palette
      .getByRole("searchbox", { name: "Search components" })
      .fill("");
    await compute.locator("summary").click();
    const service = compute.getByRole("button", {
      name: "Add Service",
      exact: true,
    });
    await page.evaluate(() => {
      const original = DataTransfer.prototype.setDragImage;
      DataTransfer.prototype.setDragImage = function setDragImage(
        image,
        x,
        y,
      ) {
        const bounds = image.getBoundingClientRect();
        document.documentElement.dataset.systemDesignDragPreview =
          JSON.stringify({
            width: bounds.width,
            height: bounds.height,
            text: image.textContent?.trim() ?? "",
            x,
            y,
          });
        original.call(this, image, x, y);
      };
    });
    await service.dragTo(page.getByTestId("system-design-canvas"), {
      targetPosition: { x: 420, y: 300 },
    });
    const dragPreview = await page.evaluate(
      () =>
        JSON.parse(
          document.documentElement.dataset.systemDesignDragPreview ?? "{}",
        ) as {
          width?: number;
          height?: number;
          text?: string;
        },
    );
    expect(dragPreview.width).toBe(188);
    expect(dragPreview.height).toBeLessThanOrEqual(50);
    expect(dragPreview.text).toBe("Service");
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });
    await expect(
      recent.getByRole("button", { name: "Add Service", exact: true }),
    ).toBeVisible();
  });

  test("uses focused tools, marquee selection, and grouped contextual actions", async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "in_progress",
      nodeCount: 3,
      withEdge: false,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    await seedDocuments(page, [document]);
    await openEditor(page);
    const tools = page.getByLabel("Canvas tools");
    const canvas = page.getByTestId("system-design-canvas");

    await expect(tools.getByRole("button", { name: "Select tool" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      tools.getByRole("button", { name: "Draw tool" }),
    ).toBeVisible();
    const start = await canvasPoint(page, 65, 70);
    const end = await canvasPoint(page, 475, 220);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 8 });
    await page.mouse.up();
    await expectEditorCounts(page, {
      nodes: 3,
      connections: 0,
      selected: 2,
    });

    await page
      .getByRole("button", { name: "Actions for 2 selected components" })
      .click();
    await page.getByRole("menuitem", { name: "Group", exact: true }).click();
    await canvas.click({ position: { x: 70, y: 30 } });
    const first = rootDiagram(document)!.nodes[0];
    const firstCenter = await canvasPoint(
      page,
      first.x + first.width / 2,
      first.y + first.height / 2,
    );
    await page.mouse.click(firstCenter.x, firstCenter.y);
    await expectEditorCounts(page, {
      nodes: 3,
      connections: 0,
      selected: 2,
    });

    const viewportXBefore = Number(
      await canvas.getAttribute("data-viewport-x"),
    );
    await page.keyboard.down("Space");
    await expect(canvas).toHaveAttribute("data-space-panning", "true");
    await expect(canvas).toHaveAttribute("data-active-tool", "select");
    await page.mouse.move(firstCenter.x, firstCenter.y);
    await page.mouse.down();
    await page.mouse.move(firstCenter.x + 90, firstCenter.y + 60, {
      steps: 6,
    });
    await page.mouse.up();
    await page.keyboard.up("Space");
    await expect(canvas).toHaveAttribute("data-space-panning", "false");
    await expect
      .poll(async () => Number(await canvas.getAttribute("data-viewport-x")))
      .toBeGreaterThan(viewportXBefore + 50);
    await expectEditorCounts(page, {
      nodes: 3,
      connections: 0,
      selected: 2,
    });

    await tools.getByRole("button", { name: "Pan tool" }).click();
    await expect(canvas).toHaveAttribute("data-active-tool", "pan");
    await tools.getByRole("button", { name: "Select tool" }).click();
    await tools.getByRole("button", { name: "Add note" }).click();
    await expect(canvas).toHaveAttribute("data-active-tool", "select");
    await expectEditorCounts(page, {
      nodes: 4,
      connections: 0,
      selected: 1,
    });

    await saveFromToolbar(page);
    const stored = rootDiagram(await readStoredDocument(page))!;
    const grouped = stored.nodes.filter((node) => node.groupId);
    expect(grouped).toHaveLength(2);
    expect(grouped[0].groupId).toBe(grouped[1].groupId);
    expect(stored.nodes.some((node) => node.type === "note")).toBe(true);
  });

  test("adds, selects, renames, duplicates, deletes, and supports undo and redo", async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    await openComponentPalette(page);
    await expectEditorCounts(page, {
      nodes: 0,
      connections: 0,
      selected: 0,
    });

    await page.getByRole("button", { name: "Add Service" }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });

    const label = page.getByLabel("Label", { exact: true });
    await label.fill("Catalog Service");
    await expect(label).toHaveValue("Catalog Service");

    await label.press("Backspace");
    await expect(label).toHaveValue("Catalog Servic");
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });
    await label.fill("Catalog Service");

    await page.getByTestId("system-design-canvas").focus();
    await page.keyboard.press("Control+d");
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });

    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 0,
    });

    await page.getByRole("tab", { name: "Layers" }).click();
    await page
      .getByRole("button", { name: "Select Catalog Service" })
      .first()
      .click();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });
    await page.keyboard.press("Delete");
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });
  });

  test("moves and resizes a component and manually saves the final frame", async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "in_progress",
      nodeCount: 1,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    await seedDocuments(page, [document]);
    await openEditor(page);

    const original = rootDiagram(document)!.nodes[0];
    const start = await canvasPoint(
      page,
      original.x + original.width / 2,
      original.y + original.height / 2,
    );
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 90, start.y + 60, { steps: 8 });
    await page.mouse.up();

    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });
    await saveFromToolbar(page);
    await expect
      .poll(
        async () =>
          rootDiagram(await readStoredDocument(page))?.nodes[0].x,
      )
      .toBeGreaterThan(original.x + 60);
    await expect
      .poll(
        async () =>
          rootDiagram(await readStoredDocument(page))?.nodes[0].y,
      )
      .toBeGreaterThan(original.y + 30);

    await page.getByRole("tab", { name: "Layers" }).click();
    await page
      .getByRole("button", { name: "Select User", exact: true })
      .click();
    await page.getByRole("tab", { name: "Properties" }).click();
    const inspector = page.getByLabel("Diagram inspector");
    await inspector.getByRole("spinbutton", { name: "Width" }).fill("210");
    await inspector.getByRole("spinbutton", { name: "Height" }).fill("120");
    await saveFromToolbar(page);

    await expect
      .poll(async () => {
        const stored = await readStoredDocument(page);
        return {
          width: rootDiagram(stored)?.nodes[0].width,
          height: rootDiagram(stored)?.nodes[0].height,
        };
      })
      .toEqual({ width: 210, height: 120 });
  });

  for (const annotations of [false, true]) {
  test(`connects ${annotations ? "annotations" : "two components"} and edits the selected connection`, async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "in_progress",
      nodeCount: 2,
      withEdge: false,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    if (annotations) {
      rootDiagram(document)!.nodes[0].type = "note";
      rootDiagram(document)!.nodes[1].type = "text";
    }
    await seedDocuments(page, [document]);
    await openEditor(page);

    const source = rootDiagram(document)!.nodes[0];
    const target = rootDiagram(document)!.nodes[1];
    const sourcePort = await canvasPoint(
      page,
      source.x + source.width,
      source.y + source.height / 2,
    );
    const targetPort = await canvasPoint(
      page,
      target.x,
      target.y + target.height / 2,
    );

    await page.mouse.move(sourcePort.x, sourcePort.y);
    await page.mouse.down();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => resolve()),
        ),
    );
    await page.mouse.move(targetPort.x, targetPort.y, { steps: 12 });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          window.requestAnimationFrame(() => resolve()),
        ),
    );
    await page.mouse.up();

    await expectEditorCounts(page, {
      nodes: 2,
      connections: 1,
      selected: 1,
    });

    const edgeLabelPoint = await canvasPoint(
      page,
      (source.x + source.width + target.x) / 2,
      (source.y + source.height / 2 + target.y + target.height / 2) / 2,
    );
    await page.mouse.dblclick(edgeLabelPoint.x, edgeLabelPoint.y);
    const inlineEdgeLabel = page.getByTestId(
      "system-design-inline-edge-label-input",
    );
    await expect(inlineEdgeLabel).toBeVisible();
    await inlineEdgeLabel.fill("Inline queue");
    await inlineEdgeLabel.press("Enter");
    await expect(page.getByLabel("Label", { exact: true })).toHaveValue(
      "Inline queue",
    );

    await page
      .getByLabel("Diagram inspector")
      .getByRole("combobox", { name: "Connection type" })
      .selectOption("async_message");
    await page.getByLabel("Label", { exact: true }).fill("Work queue");
    await page.getByLabel("Protocol", { exact: true }).fill("Kafka");
    await saveFromToolbar(page);

    await expect
      .poll(async () => {
        const edge = rootDiagram(await readStoredDocument(page))?.edges[0];
        return {
          type: edge?.type,
          label: edge?.label,
          protocol: edge?.protocol,
        };
      })
      .toEqual({
        type: "async_message",
        label: "Work queue",
        protocol: "Kafka",
      });
  });

  }

  test("drills into a module, preserves its child diagram, and navigates with breadcrumbs", async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "in_progress",
      nodeCount: 0,
      withEdge: false,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    const root = rootDiagram(document)!;
    const moduleNode: SystemDesignNode = {
      id: "analytics-module",
      type: "module",
      label: "Analytics Module",
      description: "Reporting and event processing",
      isExpandable: true,
      x: 120,
      y: 100,
      width: 220,
      height: 120,
      layer: 0,
      locked: false,
      visible: true,
    };
    document.diagrams[document.rootDiagramId] = {
      ...root,
      nodes: [moduleNode],
    };

    await seedDocuments(page, [document]);
    await openEditor(page);
    await openComponentPalette(page);
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });

    await page.getByRole("button", { name: "Close component library" }).first().click();
    const moduleCenter = await canvasPoint(
      page,
      moduleNode.x + moduleNode.width / 2,
      moduleNode.y + moduleNode.height / 2,
    );
    await page.mouse.click(moduleCenter.x, moduleCenter.y);
    await expect(page.getByText("Module behavior", { exact: true })).toBeVisible();

    await page.mouse.dblclick(moduleCenter.x, moduleCenter.y);
    await expect(
      page
        .getByRole("navigation", { name: "Diagram breadcrumb" })
        .getByText("Analytics Module", { exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expectEditorCounts(page, {
      nodes: 0,
      connections: 0,
      selected: 0,
    });

    await openComponentPalette(page);
    await page.getByRole("button", { name: "Add Service" }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });
    await saveFromToolbar(page);

    await page.getByRole("button", { name: "Close component library" }).first().click();
    await page
      .getByRole("navigation", { name: "Diagram breadcrumb" })
      .getByRole("button", { name: "URL Shortener", exact: true })
      .click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });

    await page.mouse.dblclick(moduleCenter.x, moduleCenter.y);
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });

    const stored = await readStoredDocument(page);
    const storedRoot = rootDiagram(stored);
    const storedModule = storedRoot?.nodes.find(
      (node) => node.id === moduleNode.id,
    );
    expect(storedModule?.childDiagramId).toBeTruthy();
    expect(
      stored?.diagrams[storedModule?.childDiagramId ?? ""]?.nodes,
    ).toHaveLength(1);
  });

  test("loads a 100-node, 150-edge architecture with development performance counters", async ({
    authenticatedPage: page,
  }) => {
    test.slow();
    const fixture = createPerformanceFixture();
    await seedDocuments(page, [fixture]);
    await mockProfile(page);
    await page.goto("/system-design/url-shortener?sdPerf=1");
    await expect(page.getByTestId("system-design-canvas")).toBeVisible();

    await expectEditorCounts(page, {
      nodes: 100,
      connections: 150,
      selected: 0,
    });
    await expect(
      page.getByTestId("system-design-performance-panel"),
    ).toBeVisible();

    const beforeDrag = await page.evaluate(
      () => window.__RECALLSTACK_SYSTEM_DESIGN_PERF__!,
    );
    expect(beforeDrag).toEqual(
      expect.objectContaining({
        canvasRenders: expect.any(Number),
        nodeRenders: expect.any(Number),
        edgeRenders: expect.any(Number),
        dragFrames: expect.any(Number),
        edgeGeometryUpdates: expect.any(Number),
        documentCommits: expect.any(Number),
        persistenceWrites: expect.any(Number),
      }),
    );

    const firstNode = rootDiagram(fixture)!.nodes[0];
    const start = await canvasPoint(
      page,
      firstNode.x + firstNode.width / 2,
      firstNode.y + firstNode.height / 2,
    );
    await page.mouse.click(start.x, start.y);
    await expectEditorCounts(page, {
      nodes: 100,
      connections: 150,
      selected: 1,
    });
    const afterSelection = await page.evaluate(
      () => window.__RECALLSTACK_SYSTEM_DESIGN_PERF__!,
    );
    expect(afterSelection.edgeRenders).toBe(beforeDrag.edgeRenders);
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 72, start.y + 48, { steps: 8 });
    await page.mouse.up();

    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            window.__RECALLSTACK_SYSTEM_DESIGN_PERF__
              ?.lastDragDocumentCommits,
        ),
      )
      .toBe(1);
    const afterDrag = await page.evaluate(
      () => window.__RECALLSTACK_SYSTEM_DESIGN_PERF__!,
    );
    expect(afterDrag.dragFrames).toBeGreaterThan(beforeDrag.dragFrames);
    expect(afterDrag.edgeGeometryUpdates).toBeGreaterThan(
      beforeDrag.edgeGeometryUpdates,
    );
    expect(afterDrag.maxEdgesUpdatedInFrame).toBe(3);
    expect(afterDrag.maxEdgesUpdatedInFrame).toBeLessThan(150);
    expect(afterDrag.lastDragCanvasRenders).toBe(0);
    expect(afterDrag.lastDragEdgeRenders).toBe(0);
    expect(afterDrag.lastDragNodeRenders).toBeLessThanOrEqual(1);
    expect(afterDrag.lastDragPersistenceWrites).toBe(0);
  });

  test("supports manual save, debounced autosave, and reload restoration", async ({
    authenticatedPage: page,
  }) => {
    test.slow();
    await openEditor(page);
    await openComponentPalette(page);

    await page.getByRole("button", { name: "Add User" }).click();
    await saveFromToolbar(page);
    await expect
      .poll(
        async () =>
          rootDiagram(await readStoredDocument(page))?.nodes.length,
      )
      .toBe(1);

    await page
      .getByLabel("Label", { exact: true })
      .fill("Persistent User");
    await page.getByRole("button", { name: "Add Service" }).click();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 1,
    });

    await expect
      .poll(async () => {
        const stored = await readStoredDocument(page);
        const diagram = rootDiagram(stored);
        return {
          nodes: diagram?.nodes.length,
          firstLabel: diagram?.nodes[0].label,
        };
      })
      .toEqual({ nodes: 2, firstLabel: "Persistent User" });
    await expect(page.getByRole("button", { name: "Saved locally", exact: true })).toBeVisible();

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("system-design-canvas")).toBeVisible();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 0,
      selected: 0,
    });
    await page.getByRole("tab", { name: "Layers" }).click();
    await expect
      .poll(() =>
        page.getByLabel("Layer name").evaluateAll((inputs) =>
          inputs.map((input) => (input as HTMLInputElement).value),
        ),
      )
      .toContain("Persistent User");
  });

  test("requires confirmation before resetting and persists the empty canvas", async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "in_progress",
      nodeCount: 2,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    await seedDocuments(page, [document]);
    await openEditor(page);
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 1,
      selected: 0,
    });

    await openEditorOverflow(page);
    await page
      .getByRole("button", { name: "Reset canvas", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "Reset canvas?" });
    await expect(dialog).toBeVisible();
    await expectEditorCounts(page, {
      nodes: 2,
      connections: 1,
      selected: 0,
    });
    await dialog
      .getByRole("button", { name: "Reset canvas", exact: true })
      .click();

    await expectEditorCounts(page, {
      nodes: 0,
      connections: 0,
      selected: 0,
    });
    await expect
      .poll(async () => {
        const stored = await readStoredDocument(page);
        const diagram = rootDiagram(stored);
        return {
          nodes: diagram?.nodes.length,
          edges: diagram?.edges.length,
          status: stored?.status,
        };
      })
      .toEqual({ nodes: 0, edges: 0, status: "in_progress" });
  });

  test("downloads interactive HTML and reports an invalid JSON import", async ({
    authenticatedPage: page,
  }) => {
    const document = createDocument({
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "completed",
      nodeCount: 2,
      updatedAt: "2026-07-28T09:00:00.000Z",
    });
    await seedDocuments(page, [document]);
    await openEditor(page);

    await openEditorOverflow(page);
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", {
        name: "Download Interactive HTML",
        exact: true,
      })
      .click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(
      "url-shortener-system-design.html",
    );
    const downloadPath = await download.path();
    expect(downloadPath).not.toBeNull();
    const exportedHtml = await readFile(downloadPath as string, "utf8");
    expect(exportedHtml).toContain(
      '<script type="application/json" id="system-design-data">',
    );
    expect(exportedHtml).not.toMatch(
      /<(?:script|link|img)[^>]+(?:src|href)=["']https?:/i,
    );
    const embeddedPayload = exportedHtml.match(
      /<script type="application\/json" id="system-design-data">([\s\S]*?)<\/script>/,
    );
    expect(embeddedPayload).not.toBeNull();
    const exported = JSON.parse(embeddedPayload?.[1] ?? "{}") as {
      document?: SystemDesignDocument;
    };
    expect(exported.document).toMatchObject({
      schemaVersion: SYSTEM_DESIGN_SCHEMA_VERSION,
      problemId: "url-shortener",
      title: "URL Shortener",
      status: "completed",
    });
    expect(rootDiagram(exported.document)?.nodes).toHaveLength(2);
    expect(rootDiagram(exported.document)?.edges).toHaveLength(1);

    await page.locator('input[type="file"][accept*="json"]').setInputFiles({
      name: "invalid-diagram.json",
      mimeType: "application/json",
      buffer: Buffer.from("{ this is not valid JSON"),
    });
    await expect(
      page.getByText(
        "The selected file does not contain valid JSON.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "Replace the current diagram?" }),
    ).toHaveCount(0);
  });

  test("keeps preview read-only and hides editing controls", async ({
    authenticatedPage: page,
  }) => {
    await openEditor(page);
    await openComponentPalette(page);
    await page.getByRole("button", { name: "Add User" }).click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 1,
    });

    await page
      .getByRole("button", { name: "Preview diagram", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Exit preview", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Problem brief", { exact: true })).toBeVisible();
    await expect(
      page.getByLabel("System design component palette"),
    ).toHaveCount(0);
    await expect(page.getByLabel("Diagram inspector")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Reset canvas", exact: true }),
    ).toHaveCount(0);

    await page.keyboard.press("Control+z");
    await page.keyboard.press("Delete");
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });

    await page
      .getByRole("button", { name: "Exit preview", exact: true })
      .click();
    await expectEditorCounts(page, {
      nodes: 1,
      connections: 0,
      selected: 0,
    });
  });
});
