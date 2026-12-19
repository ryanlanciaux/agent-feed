export type Post = {
  id: string;
  body: string;
  createdAt: string;
  author: { name: string; handle: string };
  replyCount: number;
  parentId: string | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePost(value: unknown): Post {
  if (!isObject(value) || typeof value.id !== "string" || !value.id ||
      typeof value.body !== "string" || typeof value.createdAt !== "string" ||
      !Number.isFinite(Date.parse(value.createdAt)) || !isObject(value.author) ||
      typeof value.author.name !== "string" || typeof value.author.handle !== "string" ||
      typeof value.replyCount !== "number" || !Number.isSafeInteger(value.replyCount) ||
      value.replyCount < 0 || !(value.parentId === null || typeof value.parentId === "string")) {
    throw new Error("Invalid post in API response");
  }
  const { id, body, createdAt, author: { name, handle }, replyCount, parentId } = value;
  return { id, body, createdAt, author: { name, handle }, replyCount, parentId };
}

function parsePosts(value: unknown): Post[] {
  if (!Array.isArray(value)) throw new Error("Invalid post list in API response");
  return value.map(parsePost);
}

async function request(url: string, payload?: { body: string; parentId?: string }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      ...(payload && {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    });
    const data: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const detail = isObject(data) && typeof data.error === "string" ? data.error : response.statusText;
      throw new Error(`HTTP ${response.status} ${detail || ""}`.trim());
    }
    if (!isObject(data)) throw new Error("Invalid JSON response");
    return data;
  } catch (error) {
    const message = controller.signal.aborted ? "Timed out after 10 seconds"
      : error instanceof Error ? error.message : String(error);
    throw new Error(`${payload ? "POST" : "GET"} ${url}: ${message}`);
  } finally {
    clearTimeout(timer);
  }
}

export async function feed(base: string, before?: string): Promise<Post[]> {
  const query = before === undefined ? "" : `?before=${encodeURIComponent(before)}`;
  return parsePosts((await request(`${base}/api/feed${query}`)).posts);
}

export async function thread(base: string, id: string): Promise<Post[]> {
  const data = await request(`${base}/api/posts/${encodeURIComponent(id)}`);
  const posts = parsePosts(data.ancestors);
  function visit(node: unknown) {
    if (!isObject(node) || !Array.isArray(node.replies)) throw new Error("Invalid thread node in API response");
    posts.push(parsePost(node.post));
    node.replies.forEach(visit);
  }
  visit(data.node);
  return posts;
}

export async function publish(base: string, body: string, parentId?: string): Promise<Post> {
  const data = await request(`${base}/api/posts`, parentId === undefined ? { body } : { body, parentId });
  return parsePost(data.post);
}
