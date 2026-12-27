// Takes the README / landing page screenshots with Playwright.
// Usage: node scripts/screenshots.mjs [url]   (default: a fresh `breadth serve` of the shop demo)
// Needs Playwright: `npm i -D playwright && npx playwright install chromium` (not a project dependency).
import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let pw;
try {
  pw = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
} catch {
  console.error("Playwright is not installed: npm i -D playwright && npx playwright install chromium");
  process.exit(1);
}
const { chromium } = pw.default ?? pw;

let url = process.argv[2];
const servers = [];
const serveGraph = (file, port) => {
  servers.push(spawn(process.execPath, [join(root, "cli/dist/breadth.mjs"), "serve", file, "--no-open", "--port", String(port)], { cwd: root, stdio: "ignore" }));
  return `http://127.0.0.1:${port}/`;
};
url ??= serveGraph("examples/shop/flowgraph.json", 4999);
// The pull request demo (a diff graph), from `npm run demo:build`.
const prUrl = serveGraph("examples/shop-pr.flowgraph.json", 4998);
await new Promise((r) => setTimeout(r, 1200));

const outDirs = [join(root, "docs/img"), join(root, "site/assets")];
for (const d of outDirs) mkdirSync(d, { recursive: true });

// CHROME=/usr/bin/google-chrome uses an installed browser instead of the downloaded one.
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME, args: ["--no-sandbox"] } : {});
async function shot(name, theme, steps, at = url) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 });
  await page.addInitScript((t) => localStorage.setItem("breadth-theme", t), theme);
  await page.goto(at);
  await page.waitForSelector(".react-flow__node");
  await page.waitForTimeout(1200);
  await steps(page);
  for (const d of outDirs) await page.screenshot({ path: join(d, `${name}.png`) });
  await page.close();
}

// Map: the first screen, with the journeys on the left
await shot("map", "light", async () => {});
// Journey: a checkout, a few steps in
const journey = async (page) => {
  await page.getByRole("button", { name: /^Checkout/ }).click();
  for (let i = 0; i < 7; i++) await page.keyboard.press("ArrowRight");
  await page.mouse.move(800, 990);
  await page.waitForTimeout(600);
};
await shot("hero-light", "light", journey);
await shot("hero-dark", "dark", journey);
// Insights: the N+1 finding highlighted on the canvas
await shot("insights", "light", async (page) => {
  await page.getByRole("tab", { name: /Insights/ }).click();
  await page.waitForTimeout(300);
  await page.locator(".insight", { hasText: "calls get_price in a loop" }).first().click();
  await page.waitForTimeout(1800);
});
// Diff: an agent-written pull request, with the removed fraud check selected
await shot(
  "diff",
  "light",
  async (page) => {
    await page.locator(".change-row", { hasText: "a check was removed" }).first().click();
    await page.waitForTimeout(1800);
  },
  prUrl,
);

await browser.close();
for (const s of servers) s.kill();
console.log("screenshots written to docs/img and site/assets");
