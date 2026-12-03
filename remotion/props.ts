export interface ExplainerStep {
  readonly title: string;
  readonly detail?: string;
}

export interface ExplainerMedia {
  /** File name inside the render's public dir (the render script copies local files there). */
  readonly src: string;
  readonly kind: "image" | "video";
  readonly label?: string;
}

export type ExplainerProps = {
  readonly title: string;
  readonly subtitle?: string;
  readonly steps: ReadonlyArray<ExplainerStep>;
  readonly media?: ExplainerMedia;
  readonly footer?: string;
  readonly accent?: string;
  readonly stepSeconds?: number;
};

export const FPS = 30;
export const WIDTH = 720;
export const HEIGHT = 1280;
export const INTRO_SECONDS = 2.5;
export const OUTRO_SECONDS = 2;
export const COMPOSITION_ID = "Explainer";

export const defaultProps: ExplainerProps = {
  title: "What changed",
  subtitle: "A 20 second explainer",
  steps: [
    { title: "Step one", detail: "Say what happens first." },
    { title: "Step two", detail: "Then what comes next." },
  ],
  footer: "agent-feed",
};

export const stepFrames = (props: ExplainerProps): number => Math.round((props.stepSeconds ?? 3.5) * FPS);

export const durationInFrames = (props: ExplainerProps): number =>
  Math.round((INTRO_SECONDS + OUTRO_SECONDS) * FPS) + stepFrames(props) * Math.max(1, props.steps.length);

/** Throws a readable error for props a render cannot use. Used by the CLI before bundling. */
export function validateProps(input: unknown): ExplainerProps {
  if (typeof input !== "object" || input === null) throw new Error("props must be a JSON object");
  const p = input as Record<string, unknown>;
  if (typeof p.title !== "string" || !p.title.trim()) throw new Error("props.title must be a non-empty string");
  if (!Array.isArray(p.steps) || p.steps.length === 0) throw new Error("props.steps must be a non-empty array");
  if (p.steps.length > 8) throw new Error("props.steps: at most 8 steps (keep it short)");
  for (const [i, s] of p.steps.entries()) {
    if (typeof s !== "object" || s === null || typeof (s as { title?: unknown }).title !== "string") {
      throw new Error(`props.steps[${i}].title must be a string`);
    }
  }
  if (p.media !== undefined) {
    const m = p.media as { src?: unknown; kind?: unknown };
    if (typeof m.src !== "string" || (m.kind !== "image" && m.kind !== "video")) {
      throw new Error('props.media must be { src: string, kind: "image" | "video" }');
    }
  }
  return input as ExplainerProps;
}
