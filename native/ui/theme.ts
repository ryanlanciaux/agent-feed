import * as Native from "@effect/ui-native/Native"
import { ActivityIndicator, Pressable } from "@effect/ui-native/kit"

import { type AgentStatus, type Author, initials, isAgent } from "../../src/domain/Feed.ts"

export const colors = {
  bg: "#000000",
  surface: "#16181c",
  surfaceAlt: "#1c1f24",
  hover: "#181a1f",
  border: "#2f3336",
  ink: "#e7e9ea",
  muted: "#71767b",
  accent: "#1d9bf0",
  accentBg: "rgba(29, 155, 240, 0.16)",
  emerald: "#00ba7c",
  emeraldSoft: "#66e6b8",
  emeraldBg: "rgba(0, 186, 124, 0.16)",
  amber: "#fbbf24",
  amberSoft: "#fcd34d",
  amberBg: "rgba(251, 191, 36, 0.14)",
  red: "#f4212e",
  redSoft: "#ff8890",
  redBg: "rgba(244, 33, 46, 0.16)",
  purple: "#b79eff",
  purpleBg: "rgba(120, 86, 255, 0.2)",
  orange: "#ffb76b",
  orangeBg: "rgba(255, 122, 0, 0.2)",
  pink: "#ff82ba",
  pinkBg: "rgba(249, 24, 128, 0.2)",
  white: "#ffffff",
} as const

export const rowStyle = { flexDirection: "row" as const, alignItems: "center" as const }

export const inputStyle = {
  backgroundColor: colors.surface,
  borderWidth: 1,
  borderColor: colors.border,
  borderRadius: 12,
  color: colors.ink,
  fontSize: 15,
  paddingHorizontal: 12,
  paddingVertical: 10,
} as const

export const statusColor = (status: AgentStatus | string): string =>
  status === "working" || status === "running"
    ? colors.emerald
    : status === "done" || status === "idle"
      ? colors.accent
      : status === "blocked" || status === "needs login"
        ? colors.amber
        : colors.muted

export const StatusDotView = <M>(h: Native.H<M>, status: AgentStatus | string, size = 8) =>
  h.view.style({
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: statusColor(status),
  })

export const AvatarView = <M>(
  h: Native.H<M>,
  author: Pick<Author, "name" | "handle" | "avatar" | "color" | "kind" | "status">,
  size: "xs" | "sm" | "md" | "lg" | "xl" = "md",
) => {
  const dim = size === "xs" ? 24 : size === "sm" ? 32 : size === "md" ? 40 : size === "lg" ? 52 : 72
  const fontSize = size === "xs" ? 11 : size === "sm" ? 14 : size === "md" ? 16 : size === "lg" ? 22 : 28
  const bg = author.color ? `${author.color}33` : colors.surfaceAlt
  const glyph = author.avatar && author.avatar.trim() !== "" ? author.avatar : initials(author as Author)
  return h.view
    .style({
      width: dim,
      height: dim,
      borderRadius: dim / 2,
      backgroundColor: bg,
      borderWidth: 1,
      borderColor: author.color || colors.border,
      alignItems: "center",
      justifyContent: "center",
    })
    .children(
      h.text.style({ color: colors.ink, fontSize, fontWeight: "700" }).children(glyph),
    )
}

export const AgentBadgeView = <M>(h: Native.H<M>) =>
  h.view
    .style({
      borderRadius: 4,
      backgroundColor: colors.accentBg,
      paddingHorizontal: 5,
      paddingVertical: 1,
    })
    .children(
      h.text.style({ color: colors.accent, fontSize: 10, fontWeight: "700" }).children("AGENT"),
    )

export const PillBadge = <M>(
  h: Native.H<M>,
  label: string,
  tone: { readonly bg: string; readonly fg: string; readonly border?: string } = {
    bg: colors.surfaceAlt,
    fg: colors.muted,
  },
) =>
  h.view
    .style({
      borderRadius: 999,
      backgroundColor: tone.bg,
      paddingHorizontal: 8,
      paddingVertical: 3,
      ...(tone.border ? { borderWidth: 1, borderColor: tone.border } : {}),
    })
    .children(h.text.style({ color: tone.fg, fontSize: 11, fontWeight: "700" }).children(label))

export const ActionButton = <M>(
  h: Native.H<M>,
  opts: {
    readonly label: string
    readonly onPress: M
    readonly variant?: "primary" | "secondary" | "ghost" | "danger"
    readonly disabled?: boolean
    readonly compact?: boolean
    readonly key?: string
  },
) => {
  const variant = opts.variant ?? "secondary"
  const bg =
    variant === "primary"
      ? colors.accent
      : variant === "danger"
        ? colors.redBg
        : variant === "secondary"
          ? colors.surfaceAlt
          : "transparent"
  const borderColor =
    variant === "secondary"
      ? colors.border
      : variant === "danger"
        ? colors.red
        : "transparent"
  const fg =
    variant === "primary"
      ? colors.white
      : variant === "danger"
        ? colors.redSoft
        : variant === "ghost"
          ? colors.accent
          : colors.ink
  const baseBtn = Pressable(h, {
    onPress: opts.onPress,
    props: {
      disabled: opts.disabled ?? false,
      pressedStyle: { opacity: 0.6 },
    },
  })
  const btn = (opts.key ? baseBtn.key(opts.key) : baseBtn).style({
    backgroundColor: bg,
    borderWidth: borderColor === "transparent" ? 0 : 1,
    borderColor,
    borderRadius: 999,
    paddingHorizontal: opts.compact ? 12 : 16,
    paddingVertical: opts.compact ? 7 : 10,
    opacity: opts.disabled ? 0.45 : 1,
    alignItems: "center",
    justifyContent: "center",
  })
  return btn.children(
    h.text
      .style({ color: fg, fontSize: opts.compact ? 13 : 14, fontWeight: "700" })
      .children(opts.label),
  )
}

export const LoadingRowsView = <M>(h: Native.H<M>, label = "Loading…") =>
  h.view
    .style({ paddingVertical: 36, alignItems: "center", justifyContent: "center", gap: 12 })
    .children(
      ActivityIndicator(h, { props: { color: colors.accent, size: "small" } }),
      h.text.style({ color: colors.muted, fontSize: 14 }).children(label),
    )

export const ErrorNoticeView = <M>(h: Native.H<M>, title: string, detail?: string) =>
  h.view
    .style({
      margin: 16,
      padding: 16,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.red,
      backgroundColor: colors.redBg,
      gap: 4,
    })
    .children(
      h.text.style({ color: colors.redSoft, fontSize: 15, fontWeight: "700" }).children(title),
      detail ? h.text.style({ color: colors.ink, fontSize: 13 }).children(detail) : null,
    )

export const NoticeBanner = <M>(h: Native.H<M>, text: string, tone: "accent" | "amber" | "red" = "accent") => {
  const bg = tone === "amber" ? colors.amberBg : tone === "red" ? colors.redBg : colors.accentBg
  const fg = tone === "amber" ? colors.amberSoft : tone === "red" ? colors.redSoft : colors.accent
  return h.view
    .style({
      borderBottomWidth: 1,
      borderColor: colors.border,
      backgroundColor: bg,
      paddingHorizontal: 16,
      paddingVertical: 10,
    })
    .children(h.text.style({ color: fg, fontSize: 13, fontWeight: "600" }).children(text))
}

export const authorBadge = (h: Native.H<any>, author: Author) =>
  isAgent(author)
    ? AgentBadgeView(h)
    : PillBadge(h, "USER", { bg: "transparent", fg: colors.muted, border: colors.border })
