import * as Native from "@effect/ui-native/Native"

export interface WebEmbedProps extends Native.ViewProps {
  readonly source?: { readonly uri: string }
  readonly allowsInlineMediaPlayback?: boolean
  readonly mediaPlaybackRequiresUserAction?: boolean
  readonly scrollEnabled?: boolean
  readonly bounces?: boolean
  readonly showsHorizontalScrollIndicator?: boolean
  readonly showsVerticalScrollIndicator?: boolean
}

const domWebView = Native.defineView(
  () => new Native.Element<never, never, Record<string, unknown>, "domWebView", Native.ViewStyle, WebEmbedProps>("domWebView"),
  {
    viewName: "ViewManagerAdapter_ExpoDomWebViewModule",
    defaults: {
      allowsInlineMediaPlayback: true,
      mediaPlaybackRequiresUserAction: false,
      bounces: false,
    },
  },
)

export const WebEmbed = <M>(
  _h: Native.H<M>,
  opts: {
    readonly key?: string
    readonly uri: string
    readonly scrollEnabled?: boolean
    readonly allowsInlineMediaPlayback?: boolean
    readonly mediaPlaybackRequiresUserAction?: boolean
  },
) => {
  const el = domWebView
    .prop("source", { uri: opts.uri })
    .prop("allowsInlineMediaPlayback", opts.allowsInlineMediaPlayback ?? true)
    .prop("mediaPlaybackRequiresUserAction", opts.mediaPlaybackRequiresUserAction ?? false)
    .prop("scrollEnabled", opts.scrollEnabled ?? false)
    .prop("bounces", false)
  return opts.key ? el.key(opts.key) : el
}

export const svgDataHtmlUri = (svg: string, bg = "#101215", zoomable = false): string => {
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=${zoomable ? "4" : "1"},user-scalable=${zoomable ? "yes" : "no"}"><style>*{box-sizing:border-box;margin:0;padding:0}html,body{width:100%;height:100%;background:${bg};display:flex;align-items:center;justify-content:center;overflow:${zoomable ? "auto" : "hidden"}}img{max-width:100%;max-height:100%;object-fit:contain;display:block}</style></head><body><img src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}" alt="Diagram"/></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export const videoPosterHtmlUri = (url: string, cover = true): string => {
  const safeUrl = `${url}#t=0.001`.replace(/"/g, "&quot;")
  const fit = cover ? "cover" : "contain"
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:100%;height:100%;background:#101214;overflow:hidden;display:flex;align-items:center;justify-content:center}video{width:100%;height:100%;object-fit:${fit};background:#101214;pointer-events:none}</style></head><body><video src="${safeUrl}" muted playsinline webkit-playsinline preload="metadata"></video></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

export const videoDataHtmlUri = (
  url: string,
  opts: {
    readonly muted: boolean
    readonly autoplay: boolean
    readonly loop: boolean
    readonly controls: boolean
    readonly cover?: boolean
  },
): string => {
  const safeUrl = url.replace(/"/g, "&quot;")
  const attrs = [
    "playsinline",
    "webkit-playsinline",
    opts.muted ? "muted" : "",
    opts.autoplay ? "autoplay" : "",
    opts.loop ? "loop" : "",
    opts.controls ? "controls" : "",
  ]
    .filter(Boolean)
    .join(" ")
  const fit = opts.cover ? "cover" : "contain"
  const html = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1"><style>*{margin:0;padding:0;box-sizing:border-box}html,body{width:100%;height:100%;background:#000;overflow:hidden;display:flex;align-items:center;justify-content:center}video{width:100%;height:100%;object-fit:${fit};background:#000}</style></head><body><video src="${safeUrl}" ${attrs} preload="auto"></video></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}
