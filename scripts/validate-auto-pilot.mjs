import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const worker = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
const config = await readFile(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const dashboard = await readFile(new URL("../public/auto-pilot.html", import.meta.url), "utf8");

const requiredWorkerRoutes = [
  "/api/auto-pilot/status",
  "/api/auto-pilot/approvals",
  "/api/auto-pilot/logs",
  "/api/auto-pilot/run",
  "/api/auto-pilot/content-draft",
  "/api/auto-pilot/content-drafts",
  "/api/auto-pilot/content-draft/update",
  "/api/auto-pilot/approval"
];

for (const route of requiredWorkerRoutes) {
  assert.ok(worker.includes(route), `Worker route missing: ${route}`);
}

assert.match(config, /"ai"\s*:\s*\{\s*"binding"\s*:\s*"AI"\s*\}/,
  "Cloudflare Workers AI binding must be configured");
assert.match(config, /"binding"\s*:\s*"HERY_KV"\s*,\s*"id"\s*:\s*"[a-f0-9]{32}"/,
  "Existing HERY_KV namespace must be declared for deployment");
assert.match(config, /"crons"\s*:\s*\[\s*"0 0-13 \* \* \*"\s*\]/,
  "Cron must run hourly from 07:00 through 20:00 WIB");
assert.ok(worker.includes('if (item.status !== "approved")'),
  "Content drafts must require an approved recommendation");
assert.ok(worker.includes("drafts.find(d => d.sourceAnalysisId === id)"),
  "An approved analysis must not create duplicate content drafts");
assert.ok(dashboard.includes("BUAT PAKET DRAF KONTEN"),
  "Approved recommendations must expose the content draft action");
assert.ok(dashboard.includes("Paket draf untuk rekomendasi ini sudah tersedia"),
  "Dashboard must explain when an existing draft is reused");
assert.ok(worker.includes('if (!sid) return Response.json({ error: "Login diperlukan" }'),
  "Auto Pilot API must require an authenticated session");
assert.ok(worker.includes('env.AI.run("@cf/meta/llama-3.1-8b-instruct"'),
  "Generative draft flow must use the configured Workers AI binding");
assert.ok(dashboard.includes("Approval Center") && dashboard.includes("Pusat Produksi Konten"),
  "Dashboard must expose approval and content production sections");
assert.ok(dashboard.includes("Periksa semua hasil"),
  "Dashboard must remind users to review generated content");

console.log("Auto Pilot checks passed: routes, authentication, approval gate, AI binding, cron schedule, and dashboard.");
