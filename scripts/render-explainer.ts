import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { COMPOSITION_ID, validateProps, type ExplainerProps } from "../remotion/props.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Remotion needs a Chromium. Prefer FEED_BROWSER, else the one Playwright already installed. */
export async function findBrowser(): Promise<string | null> {
  if (process.env.FEED_BROWSER && existsSync(process.env.FEED_BROWSER)) return process.env.FEED_BROWSER;
  try {
    const { chromium } = await import("playwright");
    const path = chromium.executablePath();
    return existsSync(path) ? path : null;
  } catch {
    return null;
  }
}

export interface ExplainOpts {
  /** Props object, or a path to a JSON file with them. */
  props: ExplainerProps | string;
  out?: string;
  /** Local screenshot (.png/.jpg/.webp) or clip (.mp4/.webm) to show next to the steps. Overrides props.media. */
  media?: string;
  onProgress?: (percent: number) => void;
}

export async function renderExplainer(opts: ExplainOpts): Promise<string> {
  const raw = typeof opts.props === "string" ? (JSON.parse(readFileSync(resolve(opts.props), "utf8")) as unknown) : opts.props;
  let props = validateProps(raw);

  const workDir = mkdtempSync(join(tmpdir(), "feed-explainer-"));
  const publicDir = join(workDir, "public");
  mkdirSync(publicDir, { recursive: true });
  const mediaSrc = opts.media ?? (props.media && existsSync(resolve(props.media.src)) ? props.media.src : undefined);
  if (mediaSrc) {
    const path = resolve(mediaSrc);
    if (!existsSync(path)) throw new Error(`media file not found: ${path}`);
    const name = basename(path);
    copyFileSync(path, join(publicDir, name));
    const kind = /\.(mp4|webm|mov)$/i.test(name) ? "video" : "image";
    props = { ...props, media: { src: name, kind, ...(props.media?.label ? { label: props.media.label } : {}) } };
  }

  const browserExecutable = await findBrowser();
  if (!browserExecutable) throw new Error("no Chromium found: set FEED_BROWSER=/path/to/chrome or run `pnpm exec playwright install chromium`");

  const { bundle } = await import("@remotion/bundler");
  const { renderMedia, selectComposition } = await import("@remotion/renderer");
  const serveUrl = await bundle({ entryPoint: join(root, "remotion/index.ts"), publicDir });
  const inputProps = props as unknown as Record<string, unknown>;
  const composition = await selectComposition({ serveUrl, id: COMPOSITION_ID, inputProps, browserExecutable });
  const out = resolve(opts.out ?? join(workDir, `explainer-${Date.now()}.mp4`));
  mkdirSync(join(out, ".."), { recursive: true });
  await renderMedia({
    composition,
    serveUrl,
    codec: "h264",
    outputLocation: out,
    inputProps,
    browserExecutable,
    crf: 23,
    pixelFormat: "yuv420p",
    muted: true,
    onProgress: ({ progress }) => opts.onProgress?.(Math.round(progress * 100)),
  });
  return out;
}

if (import.meta.main) {
  const [file, out] = process.argv.slice(2);
  if (!file) {
    console.error("usage: node scripts/render-explainer.ts <props.json> [out.mp4]");
    process.exit(2);
  }
  renderExplainer({ props: file, ...(out ? { out } : {}) }).then((p) => console.log(p));
}
