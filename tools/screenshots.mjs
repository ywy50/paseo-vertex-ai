// Renders the real settings screen in a browser with demo data and saves the listing images:
// assets/settings.png (wide), assets/discover.png (the Discover card), assets/settings-compact.png
// (phone width) and assets/icon.png.
// The Paseo SDK and its settings components are replaced by stand-ins in tools/preview, so no
// daemon, project or credentials are involved. Run: npm run screenshots
import { build } from "esbuild";
import { chromium } from "@playwright/test";
import { createServer } from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

await mkdir("dist/preview", { recursive: true });
await mkdir("assets", { recursive: true });
await build({
  entryPoints: ["tools/preview/main.tsx"],
  outfile: "dist/preview/main.js",
  bundle: true,
  platform: "browser",
  jsx: "automatic",
  logLevel: "warning",
  define: { "process.env.NODE_ENV": '"production"', __DEV__: "false" },
  alias: {
    "react-native": "react-native-web",
    "@getpaseo/plugin/client/ui": resolve("tools/preview/ui.tsx"),
    "@getpaseo/plugin/client": resolve("tools/preview/client.ts"),
    "@getpaseo/plugin": resolve("tools/preview/sdk.ts"),
  },
});

const page = (body) => Buffer.from(`<!doctype html><meta charset="utf-8"><style>html,body,#root{margin:0;height:100%;background:#1c1d22;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}</style>${body}`);
const files = new Map([
  ["/", ["text/html", page('<div id="root"></div><script src="/main.js"></script>')]],
  ["/main.js", ["text/javascript", await readFile("dist/preview/main.js")]],
  ["/icon", ["text/html", Buffer.from(`<style>html,body{margin:0;width:256px;height:256px;background:transparent}</style>${await readFile("tools/preview/icon.svg", "utf8")}`)]],
]);
const server = createServer((req, res) => {
  const file = files.get(new URL(req.url, "http://localhost").pathname);
  if (!file) return void res.writeHead(404).end();
  res.writeHead(200, { "Content-Type": file[0] }).end(file[1]);
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const base = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const errors = [];

  async function shoot(path, { width, compact }) {
    const tab = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    tab.on("pageerror", (error) => errors.push(error));
    await tab.goto(compact ? `${base}/?compact` : base);
    await tab.getByRole("button", { name: "Discover", exact: true }).click();
    await tab.getByText("Callable · 1.3 s", { exact: false }).first().waitFor();
    if (!compact) await tab.getByRole("button", { name: /Show \d+ unavailable models/ }).click();
    await tab.screenshot({ path, fullPage: true });
    if (!compact) {
      // A close-up of the Discover models card: from its heading to the next section's.
      const top = await tab.getByText("Discover models", { exact: true }).boundingBox();
      const next = await tab.getByText("Model names", { exact: true }).boundingBox();
      if (!top || !next) throw new Error("Discover models card not found");
      // Element boxes are relative to the window; a full-page clip needs page coordinates.
      const scrollY = await tab.evaluate(() => window.scrollY);
      const clip = { x: 0, y: Math.max(0, top.y + scrollY - 16), width, height: next.y - top.y };
      await tab.screenshot({ path: "assets/discover.png", fullPage: true, clip });
    }
    await tab.close();
  }

  await shoot("assets/settings.png", { width: 900, compact: false });
  await shoot("assets/settings-compact.png", { width: 400, compact: true });

  const icon = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 });
  await icon.goto(`${base}/icon`);
  await icon.screenshot({ path: "assets/icon.png", omitBackground: true });

  if (errors.length) throw errors[0];
  console.log("Wrote assets/settings.png, assets/discover.png, assets/settings-compact.png and assets/icon.png");
} finally {
  await browser?.close();
  server.close();
}
