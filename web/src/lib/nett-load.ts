import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fixtureData, parseDeployment, parseRun, type NettData } from "./nett";

const root = path.resolve(process.cwd(), ".."); // repo root (web/ is one level down)

function readJson(p: string) {
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return undefined;
  }
}

/**
 * src/data/nett.json (written by scripts/prebuild-data.mjs from the live testnet receipts) first;
 * else deployments/aevum.json + newest runs/<ts>/receipt.json; else the DEMO fixture.
 */
export function loadNett(): NettData {
  const built = readJson(path.join(process.cwd(), "src", "data", "nett.json"));
  if (built?.run) return parseDeployment(built, parseRun(built.run));

  const dep = readJson(path.join(root, "deployments", "aevum.json"));
  if (!dep) return fixtureData();
  let run;
  const runsDir = path.join(root, "runs");
  if (existsSync(runsDir)) {
    const latest = readdirSync(runsDir).filter((d) => existsSync(path.join(runsDir, d, "receipt.json"))).sort().pop();
    if (latest) {
      const raw = readJson(path.join(runsDir, latest, "receipt.json"));
      if (raw) {
        const csv = path.join(runsDir, latest, "audit.csv");
        if (existsSync(csv)) raw.auditCsv = readFileSync(csv, "utf8");
        run = parseRun(raw);
      }
    }
  }
  const data = parseDeployment(dep, run);
  // No run on disk yet: show the story shape but say so.
  return run ? data : { ...data, demo: true };
}
