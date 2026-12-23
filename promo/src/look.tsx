// The film's shared look: fonts, headline, safe areas and the app pieces that are plain markup.
import { createContext, useContext, useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, continueRender, delayRender, useVideoConfig } from "remotion";
import "@fontsource/ibm-plex-sans/latin-400.css";
import "@fontsource/ibm-plex-sans/latin-500.css";
import "@fontsource/ibm-plex-sans/latin-600.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import "@fontsource/ibm-plex-mono/latin-500.css";
import "@fontsource/ibm-plex-mono/latin-600.css";
import "@fontsource/ibm-plex-sans-condensed/latin-600.css";
import "@fontsource/ibm-plex-sans-condensed/latin-700.css";
import "../../apps/web/src/styles/tokens.css";
import "../../apps/web/src/styles/global.css";
import "./film.css";
import { Icon } from "../../apps/web/src/app/icons";

/** The frame's size, handed down so a frame can also be drawn outside Remotion (scripts/render.mjs compares frames). */
export const Size = createContext({ width: 1080, height: 1920 });
export function Sized({ children }: { children: ReactNode }) {
  const { width, height } = useVideoConfig();
  return <Size.Provider value={{ width, height }}>{children}</Size.Provider>;
}

/** Where words may go. Reels covers about the top 14% and the bottom 35%; the feed's 4:5 covers nothing. */
export function useSafe() {
  const { width, height } = useContext(Size);
  const tall = height / width > 1.5;
  return { tall, width, height, top: tall ? Math.ceil(height * 0.14) : 72, bottom: tall ? Math.floor(height * 0.65) : height - 72, side: 72 };
}

export function Stage({ children }: { children: ReactNode }) {
  const [handle] = useState(() => delayRender("fonts"));
  useEffect(() => {
    const faces = ["400 20px 'IBM Plex Sans'", "500 20px 'IBM Plex Sans'", "600 20px 'IBM Plex Sans'", "400 20px 'IBM Plex Mono'", "500 20px 'IBM Plex Mono'", "600 20px 'IBM Plex Mono'", "600 20px 'IBM Plex Sans Condensed'", "700 20px 'IBM Plex Sans Condensed'"];
    void Promise.all(faces.map((f) => document.fonts.load(f))).then((all) => {
      if (all.some((f) => f.length === 0)) throw new Error("a font did not load");
      continueRender(handle);
    });
  }, [handle]);
  return (
    <AbsoluteFill data-theme="dark" className="film">
      {children}
    </AbsoluteFill>
  );
}

export function Headline({ children, size = 150, style }: { children: ReactNode; size?: number; style?: CSSProperties }) {
  const { side, top } = useSafe();
  return (
    <div style={{ position: "absolute", left: side, right: side, top: top + 12, font: `700 ${size}px/0.94 var(--font-display)`, letterSpacing: "-0.025em", color: "var(--ink)", ...style }}>
      {children}
    </div>
  );
}

/** Puts `children` at (x, y), `scale` times as large as the app draws them. */
export function At({ x, y, scale = 1, children, style }: { x: number; y: number; scale?: number; children: ReactNode; style?: CSSProperties }) {
  return <div style={{ position: "absolute", left: x, top: y, transform: `scale(${scale})`, transformOrigin: "0 0", ...style }}>{children}</div>;
}

/** The toolbar's transport, with the app's own classes and icons (RunControls in App.tsx). */
export function Transport({ running }: { running: boolean }) {
  return (
    <div className="transport" style={{ width: "max-content" }}>
      <div className="run-controls">
        <button type="button" className={`button run-toggle ${running ? "is-running" : "button-primary"}`}>
          <Icon name={running ? "pause" : "run"} />
          <span className="button-label">{running ? "Pause" : "Run"}</span>
        </button>
        <button type="button" className="button">
          <Icon name="step" />
          <span className="button-label">Step</span>
        </button>
        <button type="button" className="button">
          <Icon name="reset" />
          <span className="button-label">Reset</span>
        </button>
        <span className="toolbar-sep" />
        <label className="run-speed">
          <select className="input" defaultValue="10000">
            <option value="10000">10,000 Hz</option>
          </select>
        </label>
      </div>
    </div>
  );
}

export function Cursor({ x, y, size = 64 }: { x: number; y: number; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} style={{ position: "absolute", left: x - size * 0.17, top: y - size * 0.085, filter: "drop-shadow(0 6px 10px #000a)" }}>
      <path d="M4 2l15 11.2-6.9.9 4 7.4-3 1.5-3.9-7.5L4 20z" fill="var(--ink)" stroke="var(--bench)" strokeWidth={1.4} strokeLinejoin="round" />
    </svg>
  );
}

/** The mark, from docs/assets/clockyard-mark.svg, without its tile. */
export function Mark({ size }: { size: number }) {
  return (
    <svg viewBox="10 8 46 48" width={size} height={(size * 48) / 46} style={{ display: "block", overflow: "visible" }}>
      <path d="M44 48H16" fill="none" stroke="var(--signal-low)" strokeWidth={5} strokeLinecap="round" />
      <path d="M16 48V16H47" fill="none" stroke="var(--signal-high)" strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={48} cy={16} r={5.5} fill="var(--signal-high)" />
      <circle cx={48} cy={48} r={4.5} fill="var(--bench)" stroke="var(--signal-low)" strokeWidth={3} />
    </svg>
  );
}
