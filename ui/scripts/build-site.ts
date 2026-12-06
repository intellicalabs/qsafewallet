// Builds the static site: landing page at / and the wallet app at /app/.
// Usage: bun run scripts/build-site.ts [outDir]   (default: ui/site)
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const UI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LANDING = join(UI_DIR, "landing", "index.html");
const PLACEHOLDER = 'href="#open"';
const APP_HREF = 'href="./app/"';
const SECRET_NAMES = ["FEE_PAYER_KEY", "LLM_API_KEY", "HEDERA_OPERATOR_KEY", "GATEWAY_SIGNER_KEY"] as const;

type SiteErrorCode = "LANDING_MISSING" | "NO_OPEN_LINK" | "BAD_OUT_DIR" | "VITE_FAILED" | "SECRET_LEAK";

class SiteBuildError extends Error {
  constructor(readonly code: SiteErrorCode, message: string) {
    super(message);
    this.name = "SiteBuildError";
  }
}

function resolveOutDir(arg: string | undefined): string {
  const out = resolve(arg ?? join(UI_DIR, "site"));
  const home = process.env.HOME ? resolve(process.env.HOME) : undefined;
  const containsUi = UI_DIR === out || UI_DIR.startsWith(out + sep);
  if (out === sep || out === home || containsUi) {
    throw new SiteBuildError("BAD_OUT_DIR", `refusing to empty ${out}: it is a root, home or ancestor of ${UI_DIR}`);
  }
  return out;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
  );
}

function scanSecrets(appDir: string): void {
  const needles: { label: string; value: string }[] = SECRET_NAMES.map((n) => ({ label: `name ${n}`, value: n }));
  for (const n of SECRET_NAMES) {
    const v = process.env[n];
    if (v) needles.push({ label: `value of ${n}`, value: v });
  }
  const hits: string[] = [];
  for (const file of walk(appDir).filter((f) => /\.(m?js|cjs)$/.test(f))) {
    const text = readFileSync(file, "utf8");
    for (const needle of needles) {
      if (text.includes(needle.value)) hits.push(`${relative(appDir, file)}: ${needle.label}`);
    }
  }
  if (hits.length > 0) {
    console.warn("WARNING: built JavaScript contains secret material (values not printed):");
    for (const h of hits) console.warn(`  ${h}`);
    throw new SiteBuildError("SECRET_LEAK", `${hits.length} secret hit(s) in built JavaScript; site not safe to publish`);
  }
}

function fmt(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function printTree(dir: string, prefix = ""): number {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  let total = 0;
  entries.forEach((e, i) => {
    const last = i === entries.length - 1;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      console.log(`${prefix}${last ? "└── " : "├── "}${e.name}/`);
      total += printTree(p, prefix + (last ? "    " : "│   "));
    } else {
      const size = statSync(p).size;
      total += size;
      console.log(`${prefix}${last ? "└── " : "├── "}${e.name}  ${fmt(size)}`);
    }
  });
  return total;
}

function main(): void {
  const outDir = resolveOutDir(process.argv[2]);

  if (!existsSync(LANDING)) {
    throw new SiteBuildError("LANDING_MISSING", `landing page not found: ${LANDING}`);
  }
  const html = readFileSync(LANDING, "utf8");
  const count = html.split(PLACEHOLDER).length - 1;
  if (count === 0) {
    throw new SiteBuildError("NO_OPEN_LINK", `no ${PLACEHOLDER} placeholder found in ${LANDING}`);
  }

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const appDir = join(outDir, "app");
  const vite = spawnSync("bunx", ["vite", "build", "--base", "./", "--outDir", appDir, "--emptyOutDir"], {
    cwd: UI_DIR,
    stdio: "inherit",
  });
  if (vite.status !== 0) {
    throw new SiteBuildError("VITE_FAILED", `vite build exited with ${vite.status ?? vite.signal ?? "unknown"}`);
  }

  scanSecrets(appDir);

  writeFileSync(join(outDir, "index.html"), html.split(PLACEHOLDER).join(APP_HREF));
  console.log(`landing: rewrote ${count} ${PLACEHOLDER} -> ${APP_HREF}`);

  console.log(`\n${outDir}/`);
  const total = printTree(outDir);
  console.log(`\ntotal ${fmt(total)}`);
  console.log(`preview: python3 -m http.server -d ${outDir} 4173`);
}

try {
  main();
} catch (err) {
  if (err instanceof SiteBuildError) {
    console.error(`site build failed [${err.code}]: ${err.message}`);
    process.exit(1);
  }
  throw err;
}
