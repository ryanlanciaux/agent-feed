import { Composition } from "remotion";
import { Explainer } from "./Explainer.tsx";
import { COMPOSITION_ID, FPS, HEIGHT, WIDTH, defaultProps, durationInFrames, type ExplainerProps } from "./props.ts";

export const Root = () => (
  <Composition
    id={COMPOSITION_ID}
    component={Explainer}
    width={WIDTH}
    height={HEIGHT}
    fps={FPS}
    durationInFrames={durationInFrames(defaultProps)}
    defaultProps={defaultProps satisfies ExplainerProps}
    calculateMetadata={({ props }) => ({ durationInFrames: durationInFrames(props) })}
  />
);
