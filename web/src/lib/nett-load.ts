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

/** deployments/aevum.json + newest runs/<ts>/receipt.json (+ audit.csv). Falls back to the DEMO fixture. */
export function loadNett(): NettData {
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
