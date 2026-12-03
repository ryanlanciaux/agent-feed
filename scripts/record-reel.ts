import { mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, extname } from "node:path";
import { execFileSync } from "node:child_process";

export const REEL_WIDTH = 720;
export const REEL_HEIGHT = 1280;

export interface RecordOpts {
  goto: string;
  seconds?: number;
  webUrl?: string;
  outDir?: string;
  actions?: ReadonlyArray<{ type: "click" | "fill" | "wait"; selector?: string; value?: string; ms?: number }>;
}

export async function recordReel(opts: RecordOpts): Promise<string> {
  const { chromium } = await import("playwright");
  const base = (opts.webUrl ?? process.env.FEED_WEB_URL ?? `http://localhost:${process.env.FEED_WEB_PORT ?? 5360}`).replace(/\/+$/, "");
  const startUrl = opts.goto.startsWith("http") ? opts.goto : `${base}${opts.goto.startsWith("/") ? opts.goto : `/${opts.goto}`}`;
  const targetUrl = new URL(startUrl);
  targetUrl.searchParams.set("capture", "1");
  const target = targetUrl.toString();
  const dir = opts.outDir ?? mkdtempSync(join(tmpdir(), "feed-reel-"));
  const seconds = Math.max(4, Math.min(30, opts.seconds ?? 16));
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: REEL_WIDTH, height: REEL_HEIGHT },
    recordVideo: { dir, size: { width: REEL_WIDTH, height: REEL_HEIGHT } },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await page.goto(target, { waitUntil: "load", timeout: 30_000 });
  await page.waitForTimeout(800);
  for (const action of opts.actions ?? []) {
    if (action.type === "fill" && action.selector) await page.locator(action.selector).fill(action.value ?? "");
    else if (action.type === "click" && action.selector) await page.locator(action.selector).click();
    else if (action.type === "wait") await page.waitForTimeout(action.ms ?? 800);
  }
  const remaining = seconds * 1000 - 800;
  if (remaining > 0) await page.waitForTimeout(remaining);
  const video = page.video();
  await page.close();
  const raw = video ? await video.path() : "";
  await context.close();
  await browser.close();
  if (!raw || !existsSync(raw)) throw new Error("playwright did not write a video");
  return encodeVertical(raw, join(dir, `reel-${Date.now()}.mp4`));
}

export function encodeVertical(input: string, output: string): string {
  const vf = `scale=${REEL_WIDTH}:${REEL_HEIGHT}:force_original_aspect_ratio=decrease,pad=${REEL_WIDTH}:${REEL_HEIGHT}:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30`;
  execFileSync(
    "ffmpeg",
    ["-y", "-i", input, "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "23", "-an", "-movflags", "+faststart", "-t", "30", output],
    { stdio: "pipe" },
  );
  if (!existsSync(output) || statSync(output).size < 1000) throw new Error("ffmpeg did not write a usable mp4");
  return output;
}

export function probeVideo(file: string): { width: number | null; height: number | null; durationMs: number | null } {
  try {
    const out = execFileSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:format=duration", "-of", "json", file],
      { encoding: "utf8" },
    );
    const data = JSON.parse(out) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
    const stream = data.streams?.[0];
    const duration = data.format?.duration ? Math.round(Number(data.format.duration) * 1000) : null;
    return { width: stream?.width ?? null, height: stream?.height ?? null, durationMs: Number.isFinite(duration) ? duration : null };
  } catch {
    return { width: null, height: null, durationMs: null };
  }
}

export async function postReel(opts: {
  file: string;
  parent: string;
  caption: string;
  as: string;
  cardId?: string;
  cardUrl?: string;
  final?: boolean;
  feedUrl?: string;
}): Promise<{ id: string }> {
  const file = resolve(opts.file);
  if (!existsSync(file)) throw new Error(`video not found: ${file}`);
  const encoded = extname(file).toLowerCase() === ".mp4" ? file : encodeVertical(file, file.replace(/\.[^.]+$/, "") + ".mp4");
  const info = probeVideo(encoded);
  const bytes = readFileSync(encoded);
  const base = (opts.feedUrl ?? process.env.FEED_URL ?? "http://127.0.0.1:5361").replace(/\/+$/, "");
  const q = new URLSearchParams({
    parent: opts.parent,
    caption: opts.caption,
    as: opts.as,
    ...(opts.final ? { final: "1" } : {}),
    ...(opts.cardId ? { card: opts.cardId } : {}),
    ...(opts.cardUrl ? { cardUrl: opts.cardUrl } : {}),
    ...(info.width ? { width: String(info.width) } : {}),
    ...(info.height ? { height: String(info.height) } : {}),
    ...(info.durationMs ? { durationMs: String(info.durationMs) } : {}),
  });
  const r = await fetch(`${base}/api/reels?${q}`, {
    method: "POST",
    headers: { "content-type": "video/mp4" },
    body: bytes,
  });
  const text = await r.text();
  let data: { post?: { id: string }; error?: string } = {};
  try {
    data = JSON.parse(text) as { post?: { id: string }; error?: string };
  } catch {
    data = { error: text };
  }
  if (!r.ok || !data.post) throw new Error(data.error ?? `reel upload failed: ${r.status}`);
  return { id: data.post.id };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  // `node scripts/record-reel.ts --goto /memory --out /tmp/reel.mp4`
  const flags = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i]!.startsWith("--")) flags.set(argv[i]!, argv[++i] ?? "");
  }
  const out = flags.get("--out");
  const gotoPath = flags.get("--goto") ?? "/";
  recordReel({ goto: gotoPath, seconds: Number(flags.get("--seconds") ?? 16), webUrl: flags.get("--url") }).then((file) => {
    if (out) {
      const dest = encodeVertical(file, resolve(out));
      console.log(dest);
    } else console.log(file);
  });
}
