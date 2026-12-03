import type { CSSProperties } from "react";
import { AbsoluteFill, Easing, Img, OffthreadVideo, Sequence, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import { FPS, INTRO_SECONDS, OUTRO_SECONDS, stepFrames, type ExplainerProps } from "./props.ts";

const font = "Geist, 'Inter', system-ui, -apple-system, 'Segoe UI', sans-serif";

const fade = (frame: number, from: number, to: number) =>
  interpolate(frame, [from, to], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.out(Easing.cubic) });

const Background = ({ accent }: { accent: string }) => {
  const frame = useCurrentFrame();
  const drift = interpolate(frame, [0, 900], [0, 120]);
  return (
    <AbsoluteFill style={{ background: "#05070b" }}>
      <AbsoluteFill style={{ background: `radial-gradient(900px 700px at ${30 + drift / 6}% -5%, ${accent}55, transparent 60%)` }} />
      <AbsoluteFill style={{ background: "radial-gradient(700px 600px at 100% 100%, #7c5cff33, transparent 60%)" }} />
    </AbsoluteFill>
  );
};

const Intro = ({ title, subtitle, accent }: { title: string; subtitle?: string; accent: string }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 16 } });
  return (
    <AbsoluteFill style={{ padding: 64, justifyContent: "center", fontFamily: font, color: "white" }}>
      <div style={{ fontSize: 26, letterSpacing: 6, textTransform: "uppercase", color: accent, opacity: fade(frame, 0, 10) }}>explainer</div>
      <div style={{ fontSize: 84, lineHeight: 1.04, fontWeight: 800, marginTop: 22, transform: `translateY(${(1 - pop) * 60}px)`, opacity: pop }}>{title}</div>
      {subtitle ? <div style={{ fontSize: 36, lineHeight: 1.3, marginTop: 28, color: "#a9b4c4", opacity: fade(frame, 14, 30) }}>{subtitle}</div> : null}
    </AbsoluteFill>
  );
};

const mediaFrame: CSSProperties = {
  width: 560,
  height: 360,
  borderRadius: 28,
  overflow: "hidden",
  border: "2px solid #ffffff22",
  boxShadow: "0 30px 80px #000a",
  background: "#0b0f17",
};

const Media = ({ media }: { media: NonNullable<ExplainerProps["media"]> }) => {
  const frame = useCurrentFrame();
  return (
    <div style={{ opacity: fade(frame, 0, 14), alignSelf: "center" }}>
      <div style={mediaFrame}>
        {media.kind === "video" ? (
          <OffthreadVideo src={staticFile(media.src)} muted style={{ width: "100%", height: "100%", objectFit: "cover" }} />
        ) : (
          <Img src={staticFile(media.src)} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "top" }} />
        )}
      </div>
      {media.label ? <div style={{ marginTop: 14, textAlign: "center", fontSize: 22, color: "#8793a6" }}>{media.label}</div> : null}
    </div>
  );
};

const Step = ({ index, total, title, detail, accent, media }: {
  index: number;
  total: number;
  title: string;
  detail?: string;
  accent: string;
  media?: ExplainerProps["media"];
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const pop = spring({ frame, fps, config: { damping: 18 } });
  return (
    <AbsoluteFill style={{ padding: "80px 64px 120px", fontFamily: font, color: "white", gap: 40 }}>
      {media ? <Media media={media} /> : null}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: media ? "flex-start" : "center", gap: 26 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20, opacity: fade(frame, 0, 8) }}>
          <div style={{ width: 72, height: 72, borderRadius: 36, background: accent, color: "#04060a", fontSize: 38, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" }}>{index + 1}</div>
          <div style={{ fontSize: 24, letterSpacing: 4, textTransform: "uppercase", color: "#8793a6" }}>step {index + 1} of {total}</div>
        </div>
        <div style={{ fontSize: media ? 58 : 70, lineHeight: 1.1, fontWeight: 750, transform: `translateY(${(1 - pop) * 40}px)`, opacity: pop }}>{title}</div>
        {detail ? <div style={{ fontSize: 34, lineHeight: 1.4, color: "#b6c0cf", opacity: fade(frame, 10, 26) }}>{detail}</div> : null}
      </div>
    </AbsoluteFill>
  );
};

const Outro = ({ footer, accent }: { footer?: string; accent: string }) => {
  const frame = useCurrentFrame();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", fontFamily: font, color: "white", opacity: fade(frame, 0, 12) }}>
      <div style={{ width: 96, height: 8, borderRadius: 4, background: accent, marginBottom: 36 }} />
      <div style={{ fontSize: 40, color: "#b6c0cf" }}>{footer ?? "agent-feed"}</div>
    </AbsoluteFill>
  );
};

export const Explainer = (props: ExplainerProps) => {
  const accent = props.accent ?? "#1d9bf0";
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const intro = Math.round(INTRO_SECONDS * FPS);
  const each = stepFrames(props);
  const outro = Math.round(OUTRO_SECONDS * FPS);
  return (
    <AbsoluteFill>
      <Background accent={accent} />
      <Sequence from={0} durationInFrames={intro}>
        <Intro title={props.title} {...(props.subtitle ? { subtitle: props.subtitle } : {})} accent={accent} />
      </Sequence>
      {props.steps.map((s, i) => (
        <Sequence key={i} from={intro + i * each} durationInFrames={each}>
          <Step index={i} total={props.steps.length} title={s.title} {...(s.detail ? { detail: s.detail } : {})} accent={accent} {...(props.media ? { media: props.media } : {})} />
        </Sequence>
      ))}
      <Sequence from={intro + props.steps.length * each} durationInFrames={outro}>
        <Outro {...(props.footer ? { footer: props.footer } : {})} accent={accent} />
      </Sequence>
      <div style={{ position: "absolute", left: 0, bottom: 0, height: 8, width: `${(frame / durationInFrames) * 100}%`, background: accent }} />
    </AbsoluteFill>
  );
};
