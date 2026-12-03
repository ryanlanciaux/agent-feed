import { dirname, resolve } from "node:path";
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";

export const EMBED_MODEL = process.env.FEED_EMBED_MODEL ?? "Xenova/all-MiniLM-L6-v2";
export const EMBED_DIM = 384;

export type EmbedFn = (texts: ReadonlyArray<string>) => Promise<Float32Array[]>;

/** Deterministic bag-of-character hashes. Used in tests and when FEED_SKIP_EMBED=1. */
export function stubEmbed(texts: ReadonlyArray<string>): Float32Array[] {
  return texts.map((text) => {
    const v = new Float32Array(EMBED_DIM);
    const s = text.toLowerCase();
    for (let i = 0; i < s.length; i++) {
      const a = s.charCodeAt(i);
      const b = s.charCodeAt(Math.min(s.length - 1, i + 1));
      const idx = (Math.imul(a, 16777619) ^ Math.imul(b, 2166136261) ^ i) >>> 0;
      v[idx % EMBED_DIM] += 1;
      v[(idx >>> 8) % EMBED_DIM] += 0.5;
    }
    return l2(v);
  });
}

export function l2(v: Float32Array): Float32Array {
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i]! * v[i]!;
  n = Math.sqrt(n) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i]! / n;
  return out;
}

export function cosine(a: Float32Array, b: Float32Array): number {
  const n = Math.min(a.length, b.length);
  let s = 0;
  for (let i = 0; i < n; i++) s += a[i]! * b[i]!;
  return s;
}

export function encodeVector(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

export function decodeVector(buf: Buffer | Uint8Array): Float32Array {
  const copy = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  // Copy to a guaranteed even offset so Float32Array isn't misaligned.
  const aligned = new Float32Array(copy.byteLength / 4);
  aligned.set(new Float32Array(copy.buffer, copy.byteOffset, aligned.length));
  return aligned;
}

const cacheDir = () => process.env.FEED_MODEL_CACHE ?? resolve(homedir(), ".cache/agent-feed/models");

let pipelinePromise: Promise<EmbedFn> | null = null;

export function embedder(): EmbedFn {
  if (process.env.FEED_SKIP_EMBED === "1") return (texts) => Promise.resolve(stubEmbed(texts));
  return realEmbed;
}

async function realEmbed(texts: ReadonlyArray<string>): Promise<Float32Array[]> {
  const run = await getPipeline();
  return run(texts);
}

async function getPipeline(): Promise<EmbedFn> {
  if (!pipelinePromise) pipelinePromise = loadPipeline();
  return pipelinePromise;
}

async function loadPipeline(): Promise<EmbedFn> {
  const dir = cacheDir();
  mkdirSync(dir, { recursive: true });
  process.env.HF_HUB_CACHE ??= dir;
  process.env.TRANSFORMERS_CACHE ??= dir;
  const { pipeline } = await import("@huggingface/transformers");
  const extractor = await pipeline("feature-extraction", EMBED_MODEL, {
    cache_dir: dir,
    dtype: "q8",
  });
  return async (texts) => {
    const out: Float32Array[] = [];
    for (const text of texts) {
      const clipped = text.replace(/\s+/g, " ").slice(0, 2000) || " ";
      const result = await extractor(clipped, { pooling: "mean", normalize: true });
      const data = Array.from(result.data as ArrayLike<number>);
      const v = new Float32Array(EMBED_DIM);
      for (let i = 0; i < Math.min(EMBED_DIM, data.length); i++) v[i] = Number(data[i]);
      out.push(l2(v));
    }
    return out;
  };
}

export function resetEmbedderForTests(): void {
  pipelinePromise = null;
}

/** Used only to keep dirname() "used" if a bundler looks; cache path helper for tests. */
export function embedCacheDir(): string {
  return dirname(resolve(cacheDir(), "dummy"));
}
