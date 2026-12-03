import type { Author, Media, Post } from "../domain/Feed.ts";

export type StoryItem = { readonly post: Post; readonly media: Media; readonly seen?: boolean };
export type StoryGroup = { readonly author: Author; readonly items: ReadonlyArray<StoryItem> };

export const storyId = (item: StoryItem): string => item.media.id;

/** Stories are what the user has not watched yet. Everything else lives in the Reels view. */
export const isUnseen = (item: StoryItem): boolean => item.seen !== true;

/**
 * Group playable reels by author, keeping the input order (newest first) for both the groups
 * and the items inside them. `include` picks which reels count; the default is "not seen yet".
 */
export function groupStories(
  reels: ReadonlyArray<StoryItem>,
  include: (item: StoryItem) => boolean = isUnseen,
): StoryGroup[] {
  const by = new Map<string, { author: Author; items: StoryItem[] }>();
  const order: string[] = [];
  for (const item of reels) {
    if (item.media.kind !== "reel" && item.media.kind !== "video") continue;
    if (!include(item)) continue;
    const handle = item.post.author.handle;
    let group = by.get(handle);
    if (!group) {
      group = { author: item.post.author, items: [] };
      by.set(handle, group);
      order.push(handle);
    }
    group.items.push(item);
  }
  return order.map((handle) => by.get(handle)!);
}

export function withSeen(seen: ReadonlyArray<string>, id: string): string[] {
  return seen.includes(id) ? [...seen] : [...seen, id];
}

export function findGroup(groups: ReadonlyArray<StoryGroup>, handle: string): { group: StoryGroup; index: number } | null {
  const index = groups.findIndex((g) => g.author.handle === handle);
  const group = index >= 0 ? groups[index] : undefined;
  return group ? { group, index } : null;
}
