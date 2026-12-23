import { Composition, registerRoot, Still } from "remotion";
import { Film, MOMENTS } from "./Film";
import { Sized } from "./look";
import { Check, STILLS } from "./Stills";
import { BEATS, FPS, frame } from "./timeline";

registerRoot(() => (
  <>
    <Composition id="film-9x16" component={Film} width={1080} height={1920} fps={FPS} durationInFrames={frame(BEATS)} />
    <Composition id="film-4x5" component={Film} width={1080} height={1350} fps={FPS} durationInFrames={frame(BEATS)} />
    <Composition id="moments-9x16" component={Film} defaultProps={{ blurred: true }} width={1080} height={1920} fps={FPS} durationInFrames={MOMENTS.length} />
    <Composition id="moments-4x5" component={Film} defaultProps={{ blurred: true }} width={1080} height={1350} fps={FPS} durationInFrames={MOMENTS.length} />
    <Still id="check" component={Check} width={1536} height={864} />
    {STILLS.map(({ id, component: Frame, height }) => (
      <Still
        key={id}
        id={`still-${id}`}
        component={() => (
          <Sized>
            <Frame />
          </Sized>
        )}
        width={1080}
        height={height}
      />
    ))}
  </>
));
