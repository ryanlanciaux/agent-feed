import type { Html } from "@effect/ui/html";

const paths = {
  home: "M12 3.2 2.5 10.6l1.2 1.6L5 11.2V20a1 1 0 0 0 1 1h4.5v-6h3v6H18a1 1 0 0 0 1-1v-8.8l1.3 1 1.2-1.6L12 3.2Z",
  bell: "M12 2.5a6.5 6.5 0 0 0-6.5 6.5v3.6L3.7 16a1 1 0 0 0 .9 1.5h14.8a1 1 0 0 0 .9-1.5l-1.8-3.4V9A6.5 6.5 0 0 0 12 2.5Zm-2.7 17h5.4a2.7 2.7 0 0 1-5.4 0Z",
  user: "M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm-8 9c0-4.1 3.6-7 8-7s8 2.9 8 7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1Z",
  reply: "M1.8 10c0-4.4 3.6-8 8-8h4.4a8.1 8.1 0 0 1 3.9 15.2l-8.1 4.5V18h-.1a8 8 0 0 1-8.1-8Zm8-6a6 6 0 1 0 0 12h2.1v2.3l5.2-2.9A6.1 6.1 0 0 0 14.1 4H9.8Z",
  back: "M7.4 13 13 18.6 11.6 20l-8-8 8-8L13 5.4 7.4 11H21v2H7.4Z",
  feather: "M20.7 3.3c-6.2-.9-11.6 2.8-13.2 9.1L4 20l1.4.6 1.6-3.6c3.7.3 7.4-1.4 9.1-4.6l-3.6-.3 4.6-2.1c1.2-2 2.1-4.4 3.6-6.7Z",
  bolt: "M13 2 4 14h6l-1 8 9-12h-6l1-8Z",
  gear: "M19.4 13c.1-.3.1-.7.1-1s0-.7-.1-1l2-1.5-2-3.5-2.4 1c-.5-.4-1.1-.7-1.7-1L13 3h-2l-.3 2.5c-.6.3-1.2.6-1.7 1l-2.4-1-2 3.5 2 1.5c-.1.3-.1.7-.1 1s0 .7.1 1l-2 1.5 2 3.5 2.4-1c.5.4 1.1.7 1.7 1L11 21h2l.3-2.5c.6-.3 1.2-.6 1.7-1l2.4 1 2-3.5-2-1.5ZM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7Z",
  memory: "M7 3h10a2 2 0 0 1 2 2v15l-7-3-7 3V5a2 2 0 0 1 2-2Zm2 5h6v2H9V8Zm0 4h6v2H9v-2Z",
  reels: "M8 3h8a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Zm0 3v2h3V6H8Zm5 0v2h3V6h-3ZM8 16v2h3v-2H8Zm5 0v2h3v-2h-3Z",
} as const;

export type IconName = keyof typeof paths;

export const Icon = <M>(h: Html.H<M>, name: IconName, className = "size-5") =>
  h.svg
    .class(className)
    .attrs({ viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": "true" })
    .children(h.path.attr("d", paths[name]));
