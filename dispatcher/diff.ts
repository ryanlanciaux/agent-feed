import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { promisify } from "node:util";
import { stripCodeAndQuotes } from "../src/shared/plan.ts";
import type { ExplainerSection } from "../src/shared/explainer.ts";

export interface Hunk {
  file: string;
  code: string;
}

const sensitiveFile = /(?:^|\/)(?:\.env.*|\.npmrc|\.netrc|\.ssh|\.aws|id_(?:rsa|ed25519)|[^/]*(?:credential|secret|password|token)[^/]*|[^/]+\.(?:pem|key|p12|pfx|jks|keystore|env))(?:\/|$)/i;
const sensitiveText = /(?:password|passwd|secret|credential|api[_-]?key|access[_-]?key|private[_-]?key|token|authorization|bearer\s|BEGIN .*KEY|https?:\/\/|\b(?:sk-|gh[pousr]_|github_pat_|AKIA|xox[baprs]-)|[A-Za-z0-9+/=_-]{40,}|[\x00-\x08\x0b-\x1f\uFFFD])/i;

export function safeDiffText(text: string): boolean {
  return !sensitiveText.test(text);
}

// Keep the index and working tree separate. Only a named commit or explicit
// staged/unstaged overview can broaden the search beyond paths in the thread.
export async function readDiff(cwd: string, request: string, target: string): Promise<Hunk[]> {
  const git = async (...args: string[]) => (await promisify(execFile)("git", [
    "--no-optional-locks", "--literal-pathspecs", "-c", "core.fsmonitor=false", ...args,
  ], { cwd, encoding: "utf8", timeout: 5000, maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  })).stdout;
  if ((await git("rev-parse", "--show-toplevel")).trim() !== realpathSync(cwd)) return [];

  const scope = stripCodeAndQuotes(request).replace(/^\[[^\]\n]+\]\s/gm, "");
  const staged = /(?:^|\s)staged(?=\s|[.!?,]?(?:$|\s))/i.test(scope);
  if (staged && /\b(?:not|except|exclude|excluding|ignore|without|no|avoid|skip|non|don['’]t)\b/i.test(request)) return [];
  const unstaged = /(?:^|\s)unstaged(?=\s|[.!?,]?(?:$|\s))/i.test(scope);
  if (staged && unstaged) return [];
  const paths = (s: string) => new Set(s.match(/[\w./-]+/g)
    ?.map(p => p.replace(/^\.\//, "").replace(/\.$/, ""))
    .filter(p => /\.[\w-]+$/.test(p)));
  const requested = paths(request);
  const mentioned = requested.size ? requested : paths(target);
  const hashes = (s: string) => [...new Set(s.match(/\b[a-f\d]{7,12}\b|\b[a-f\d]{40}\b/gi))];
  const named = hashes(request);
  const refs = staged || unstaged || named.length || requested.size ? named : hashes(target);
  if (refs.length > 1 || (refs.length && (staged || unstaged))) return [];
  const ref = refs[0] && (await git("rev-parse", "--verify", refs[0] + "^{commit}")).trim();
  if (ref && !ref.startsWith(refs[0]!.toLowerCase())) return [];
  const source = ref ? ["show", "--format=", "--no-show-signature", ref]
    : ["diff", ...(staged ? ["--cached"] : [])];
  const flags = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--ignore-submodules=all"];
  const changed = (await git(...source, ...flags, "--name-only", "-z", "--")).split("\0").filter(Boolean);
  const scoped = mentioned.size > 0 && (!named.length || requested.size > 0);
  const files = changed.filter(file => /^[\w./-]+$/.test(file) && !sensitiveFile.test(file) && safeDiffText(file)
    && (scoped ? mentioned.has(file) : ref || staged || unstaged));
  if (!files.length || files.length > 30) return [];

  const patch = await git(...source, ...flags, "--unified=1", "--src-prefix=a/", "--dst-prefix=b/", "--", ...files);
  const hunks: Hunk[] = [];
  let size = 0;
  for (const block of patch.split(/^diff --git /m)) {
    const file = block.match(/^a\/(\S+) b\/\1\n/)?.[1];
    if (!file || !files.includes(file) || /^(?:new file mode|deleted file mode|old mode|new mode) 120000/m.test(block)) continue;
    for (const code of block.split(/(?=^@@ -)/m).slice(1)) {
      if (code.length > 3000 || !safeDiffText(code) || !/^[+-]/m.test(code)) continue;
      size += code.length;
      if (size > 18000 || hunks.length >= 40) return [];
      hunks.push({ file, code });
    }
  }
  return hunks;
}

export function annotations(raw: string, hunks: Hunk[]): ExplainerSection[] {
  if (!safeDiffText(raw)) throw new Error("Omit sensitive text.");
  const seen = new Set<number>();
  const sections: ExplainerSection[] = [];
  for (const match of raw.matchAll(/^\/\/ @change (\d+) (.+?) :: (.+)$/gm)) {
    const id = Number(match[1]);
    const hunk = hunks[id - 1];
    const heading = match[2]!.trim();
    const body = match[3]!.trim();
    if (!hunk || seen.has(id) || !heading || !body || heading.length > 160 || body.length > 800) {
      throw new Error("Use distinct supplied hunk numbers and concise annotations.");
    }
    seen.add(id);
    sections.push({ heading, body, code: hunk.code, files: [hunk.file], language: "diff" });
  }
  if (!sections.length || sections.length > 6) throw new Error("Supply 1–6 @change annotations.");
  return sections;
}
