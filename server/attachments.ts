import { createReadStream, statSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { HttpError, type FeedDb } from "./db.ts";
import type { MediaStore } from "./media.ts";

type Attachment = { bytes: Buffer; mime: string; ext: string };

function identify(bytes: Buffer): Attachment {
  const tag = (offset: number, size: number) => bytes.toString("latin1", offset, offset + size);
  const file = (mime: string, ext: string) => ({ bytes, mime, ext });
  if (bytes.length >= 24 && bytes.toString("hex", 0, 8) === "89504e470d0a1a0a" && tag(12,4) === "IHDR") return file("image/png", "png");
  if (bytes.toString("hex", 0, 3) === "ffd8ff") return file("image/jpeg", "jpg");
  if (["GIF87a", "GIF89a"].includes(tag(0,6))) return file("image/gif", "gif");
  if (tag(0,4) === "RIFF" && tag(8,4) === "WEBP") return file("image/webp", "webp");
  if (bytes.toString("hex", 0, 4) === "1a45dfa3" && bytes.subarray(0,128).includes("webm")) return file("video/webm", "webm");
  if (tag(4,4) === "ftyp" && /^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash)/.test(tag(8,4))) return file("video/mp4", "mp4");
  throw new HttpError(415, "Attach PNG, JPEG, GIF, WebP, MP4 or WebM files.");
}

export async function readAttachments(req: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 81_000_000) throw new HttpError(413, "Attachments exceed 80 MB.");
    chunks.push(chunk);
  }
  let form: FormData;
  try {
    form = await new Response(Buffer.concat(chunks), { headers: { "content-type": req.headers["content-type"]! } }).formData();
  } catch { throw new HttpError(400, "Invalid multipart data."); }
  const files = form.getAll("media");
  if (!files.length || files.length > 12) throw new HttpError(400, "Attach 1–12 files.");
  const attachments: Attachment[] = [];
  let total = 0;
  for (const entry of files) {
    if (typeof entry === "string" || !entry.size) throw new HttpError(400, "Expected a nonempty file.");
    total += entry.size;
    if (total > 80_000_000 || entry.size > 40_000_000) throw new HttpError(413, "Maximum 40 MB per file and 80 MB per post.");
    attachments.push(identify(Buffer.from(await entry.arrayBuffer())));
  }
  const fields: Record<string, unknown> = {};
  for (const k of ["body", "as", "parentId", "attention"]) fields[k] = form.get(k);
  if (form.has("choices")) fields.choices = form.getAll("choices");
  if (form.has("blocks")) {
    try { fields.blocks = JSON.parse(String(form.get("blocks"))); }
    catch { throw new HttpError(400, "Invalid blocks JSON."); }
  }
  fields.final = form.get("final") === "true";
  return { fields, attachments };
}

export function publish(db: FeedDb, media: MediaStore, input: Parameters<FeedDb["createPost"]>[0], attachments: Attachment[], insertBlocks?: (postId: string) => void) {
  const written: string[] = [];
  try {
    return db.createPost(input, postId => {
      insertBlocks?.(postId);
      for (const [i, item] of attachments.entries()) {
        const file = media.writeFile(postId + "-" + i, item.ext, item.bytes);
        written.push(file);
        media.add({ postId, file, mime: item.mime, kind: item.mime.startsWith("image/") ? "image" : "video", caption: "" });
      }
    });
  } catch (error) {
    for (const name of written) rmSync(join(media.dir, name), { force: true });
    throw error;
  }
}

// Safari probes video files with byte ranges before playback.
export function serveMedia(req: IncomingMessage, res: ServerResponse, file: string, mime: string) {
  const size = statSync(file).size;
  const range = req.headers.range;
  let start = 0, end = size - 1;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    start = m?.[1] ? Number(m[1]) : Math.max(0, size - Number(m?.[2]));
    if (m?.[1] && m[2]) end = Math.min(end, Number(m[2]));
    if (!m || start > end) {
      res.writeHead(416, { "content-range": "bytes */" + size }).end();
      return;
    }
    res.setHeader("content-range", `bytes ${start}-${end}/${size}`);
  }
  res.writeHead(range ? 206 : 200, {
    "accept-ranges": "bytes", "content-type": mime, "content-length": end - start + 1,
    "cache-control": "private, max-age=86400", "x-content-type-options": "nosniff",
  });
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(file, { start, end });
  res.on("close", () => stream.destroy());
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}
