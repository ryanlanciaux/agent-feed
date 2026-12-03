import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { aliasesForProject, type ProjectCatalogEntry } from "../src/shared/ontology.ts";

export const SKIP_PROJECT_NAMES = new Set(["second-brain"]);

export function projectsRoot(): string {
  const raw = process.env.FEED_PROJECTS_DIR ?? resolve(homedir(), "projects");
  return resolve(raw.replace(/^~(?=$|\/)/, homedir()));
}

export interface ScannedProject {
  name: string;
  path: string;
  summary: string;
  lastCommit: string | null;
  aliases: string[];
}

export function scanProjects(root = projectsRoot()): ScannedProject[] {
  if (!existsSync(root) || !statSync(root).isDirectory()) return [];
  const out: ScannedProject[] = [];
  for (const name of readdirSync(root).sort()) {
    if (name.startsWith(".") || SKIP_PROJECT_NAMES.has(name)) continue;
    const path = join(root, name);
    let st;
    try {
      st = statSync(path);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    if (!existsSync(join(path, ".git"))) continue;
    out.push({
      name,
      path,
      summary: describeRepo(path),
      lastCommit: lastCommitTime(path),
      aliases: aliasesForProject(name),
    });
  }
  return out;
}

export function describeRepo(path: string): string {
  const fromReadme = readmeBlurb(path);
  if (fromReadme) return fromReadme;
  const pkg = join(path, "package.json");
  if (existsSync(pkg)) {
    try {
      const data = JSON.parse(readFileSync(pkg, "utf8")) as { description?: unknown };
      if (typeof data.description === "string" && data.description.trim()) {
        return data.description.trim().replace(/\s+/g, " ").slice(0, 160);
      }
    } catch {
      // ignore bad package.json
    }
  }
  return "";
}

function readmeBlurb(path: string): string {
  for (const name of ["README.md", "Readme.md", "readme.md", "README"]) {
    const p = join(path, name);
    if (!existsSync(p)) continue;
    let text = "";
    try {
      text = readFileSync(p, "utf8").slice(0, 8000);
    } catch {
      continue;
    }
    if (text.startsWith("---")) {
      const end = text.indexOf("\n---", 3);
      if (end >= 0) text = text.slice(end + 4);
    }
    const lines = text.split(/\r?\n/);
    const paras: string[] = [];
    let buf: string[] = [];
    const flush = () => {
      const s = buf.join(" ").replace(/\s+/g, " ").trim();
      if (s) paras.push(s);
      buf = [];
    };
    for (const line of lines) {
      const t = line.trim();
      if (!t) {
        flush();
        continue;
      }
      if (/^#{1,6}\s/.test(t) || /^```/.test(t) || /^[-*_]{3,}$/.test(t)) {
        flush();
        continue;
      }
      buf.push(t.replace(/^>\s*/, "").replace(/^[-*+]\s+/, "").replace(/^\d+\.\s+/, ""));
    }
    flush();
    const pick = paras.find((p) => p.length > 20) ?? paras[0];
    if (pick) return pick.slice(0, 160);
  }
  return "";
}

export function lastCommitTime(path: string): string | null {
  try {
    const out = execFileSync("git", ["-C", path, "log", "-1", "--format=%cI"], {
      encoding: "utf8",
      timeout: 4000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out || null;
  } catch {
    return null;
  }
}

export function toCatalog(projects: ReadonlyArray<ScannedProject>): ProjectCatalogEntry[] {
  return projects.map((p) => ({
    id: `project:${p.name}`,
    name: p.name,
    path: p.path,
    summary: p.summary,
    ...(p.lastCommit ? { lastCommit: p.lastCommit } : {}),
    aliases: p.aliases,
  }));
}
