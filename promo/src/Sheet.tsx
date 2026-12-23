// Clockyard's canvas as SVG. Positions, routes, port layouts and label sides come from the app's own modules, colours
// and sizes from its tokens; only the drawing calls are written again, shape for shape from `paintBody` in
// apps/web/src/canvas/scene.ts, since Pixi draws on its own clock and a film frame must be a function of time.
import { memo, type ReactNode } from "react";
import { labelTags } from "../../apps/web/src/canvas/geometry";
import { definitionName, layoutOf, PICTURE, pinLabel, PIXEL, setDefinitionLayouts } from "../../apps/web/src/canvas/layout";
import { routes } from "../../apps/web/src/canvas/routing";
import {
  DEFAULT_ADDRESS,
  DEFAULT_FIELDS,
  endOwner,
  fieldRanges,
  hex,
  isFielded,
  isMemory,
  litPixels,
  screenSize,
  widthOf,
  type Circuit,
  type CircuitComponent,
  type Definition,
} from "../../apps/web/src/editor/document";
import catchFile from "../../examples/catch.clockyard.json";

const file = catchFile as unknown as { circuit: Circuit; definitions: Definition[] };
setDefinitionLayouts(file.definitions);
export const CPU = file.circuit;
export const sheetOf = (id: string) => file.definitions.find((d) => d.id === id)!.circuit;

/** What the engine said each wire and port carries (data/catch.json); absent is not simulated yet. */
export type State = { wires: Record<string, number>; ports: Record<string, Record<string, number>>; widths: Record<string, number>; screen?: number[] };
export type View = { x: number; y: number; w: number; h: number };

const C = 16;
const v = (token: string) => `var(--${token})`;
const OUTLINE = { stroke: v("line-strong"), strokeWidth: 1.5 };
const BODY = { fill: v("panel-raised"), ...OUTLINE };

const cached = new WeakMap<Circuit, ReturnType<typeof routes>>();
export const routesOf = (circuit: Circuit) => {
  let r = cached.get(circuit);
  if (!r) cached.set(circuit, (r = routes(circuit)));
  return r;
};

function Text({ x, y, anchor = "middle", base = "central", fill = v("ink-muted"), angle = 0, halo = false, size = 11, children }: { x: number; y: number; anchor?: "start" | "middle" | "end"; base?: "central" | "hanging" | "auto"; fill?: string; angle?: number; halo?: boolean; size?: number; children: ReactNode }) {
  return (
    <text
      x={x}
      y={y}
      textAnchor={anchor}
      dominantBaseline={base}
      transform={angle ? `rotate(${angle} ${x} ${y})` : undefined}
      style={{ font: `500 ${size}px var(--font-mono)`, fill, whiteSpace: "pre", ...(halo && { stroke: v("bench"), strokeWidth: 3, strokeLinejoin: "round", paintOrder: "stroke" }) }}
    >
      {children}
    </text>
  );
}

function Shape({ part, state, screen }: { part: CircuitComponent; state: State; screen?: number[] }) {
  const { width, height, inputs } = layoutOf({ ...part, rotation: 0 });
  const [w, h] = [width * C, height * C];
  const value = (port: string) => state.ports[part.id]?.[port];
  const box = <rect width={w} height={h} rx={3} {...BODY} />;
  switch (part.kind) {
    case "switch":
      if (width > 2) return box;
      return (
        <>
          {box}
          {value("out") === 1 ? (
            <>
              <rect x={8} y={8} width={16} height={16} rx={2} fill={v("signal-high")} />
              <path d="M16 12v8" stroke={v("on-signal-high")} strokeWidth={2} strokeLinecap="round" />
            </>
          ) : (
            <rect x={9} y={9} width={14} height={14} rx={2} fill="none" stroke={v("signal-low")} strokeWidth={2} />
          )}
        </>
      );
    case "led":
      if (width > 2) return box;
      return (
        <>
          <path d="M0 16H6" {...OUTLINE} />
          {value("in") === 1 ? (
            <>
              <circle cx={16} cy={16} r={18} fill={v("signal-high-soft")} />
              <circle cx={16} cy={16} r={11} fill={v("signal-high")} />
            </>
          ) : (
            <circle cx={16} cy={16} r={10} fill={v("panel-raised")} stroke={v("signal-low")} strokeWidth={2} />
          )}
        </>
      );
    case "clock":
      return (
        <>
          {box}
          <path d="M4.8 22.4H11.2V9.6H20.8V22.4H27.2" fill="none" stroke={value("out") === 1 ? v("signal-high") : v("signal-low")} strokeWidth={2} strokeLinejoin="round" />
        </>
      );
    case "seg7":
      return (
        <>
          {box}
          <Segments bits={value("seg") ?? 0} />
        </>
      );
    case "keyboard":
      return (
        <>
          {box}
          <rect x={2.7 * C} y={1.45 * C} width={C} height={0.3 * C} rx={2} fill="none" stroke={v("line-strong")} />
          {[0.3, 0.9, 1.5, 2.1].map((x) => (
            <rect key={x} x={x * C} y={1.45 * C} width={0.45 * C} height={0.3 * C} rx={2} fill="none" stroke={v("line-strong")} />
          ))}
        </>
      );
    case "rom":
    case "ram":
    case "screen":
    case "dff": {
      const clk = part.kind === "rom" ? null : part.kind === "dff" ? 3 * C : 7 * C;
      return (
        <>
          {box}
          {clk !== null && <path d={`M0 ${clk - 6}L8 ${clk}L0 ${clk + 6}`} fill="none" {...OUTLINE} />}
          {part.kind === "screen" && <Picture part={part} words={screen ?? []} />}
        </>
      );
    }
    case "split":
    case "merge":
      return <rect width={w} height={h} rx={3} fill={v("panel-raised")} stroke={v("signal-bus")} strokeWidth={1.5} />;
    case "not":
      return (
        <>
          <path d={`M0 0L${2.5 * C} ${C}L0 ${2 * C}Z`} {...BODY} />
          <circle cx={2.75 * C} cy={C} r={4} {...BODY} />
        </>
      );
    case "and":
    case "nand": {
      const front = part.kind === "and" ? 4 * C : 3.5 * C;
      const top = h / 2 - 2 * C;
      return (
        <>
          <path d={`M0 ${top}H${front - 2 * C}A${2 * C} ${2 * C} 0 0 1 ${front - 2 * C} ${top + 4 * C}H0Z`} {...BODY} />
          {height > 4 && <path d={`M0 0V${h}`} {...OUTLINE} />}
          {part.kind === "nand" && <circle cx={3.75 * C} cy={top + 2 * C} r={4} {...BODY} />}
        </>
      );
    }
    case "or":
    case "nor":
    case "xor":
    case "xnor": {
      const exclusive = part.kind === "xor" || part.kind === "xnor";
      const inverted = part.kind === "nor" || part.kind === "xnor";
      const back = exclusive ? 0.5 * C : 0;
      const tip = inverted ? 3.5 * C : 4 * C;
      const H = 4 * C;
      const top = h / 2 - 2 * C;
      const k = back + 0.6 * (tip - back);
      return (
        <>
          <path d={`M${back} ${top}Q${k} ${top} ${tip} ${top + H / 2}Q${k} ${top + H} ${back} ${top + H}Q${back + C} ${top + H / 2} ${back} ${top}Z`} {...BODY} />
          {exclusive && <path d={`M0 ${top}Q${C} ${top + H / 2} 0 ${top + H}`} fill="none" {...OUTLINE} />}
          {height > 4 && <path d={`M${back} 0V${top}M${back} ${top + H}V${h}${exclusive ? `M0 0V${top}M0 ${top + H}V${h}` : ""}`} {...OUTLINE} />}
          {Object.values(inputs).map((p) => {
            const t = (p.y * C - top) / H;
            const reach = back + (t > 0 && t < 1 ? 2 * t * (1 - t) * C : 0);
            return reach > 0 && <path key={p.y} d={`M0 ${p.y * C}H${reach}`} {...OUTLINE} />;
          })}
          {inverted && <circle cx={3.75 * C} cy={top + 2 * C} r={4} {...BODY} />}
        </>
      );
    }
    default:
      return box;
  }
}

/** A digit's segments, in a 3 by 4 cell body (ADR 0021): a at the top, then clockwise, g in the middle, dp. */
export function Segments({ bits }: { bits: number }) {
  const [l, r, t, m, b] = [0.9 * C, 2.1 * C, 0.6 * C, 2 * C, 3.4 * C];
  const lines = [
    [l, t, r, t],
    [r, t, r, m],
    [r, m, r, b],
    [l, b, r, b],
    [l, m, l, b],
    [l, t, l, m],
    [l, m, r, m],
  ] as const;
  const tone = (bit: number) => ((bits >> bit) & 1 ? { color: v("signal-high") } : { color: v("signal-low"), opacity: 0.25 });
  return (
    <>
      {lines.map(([x1, y1, x2, y2], bit) => {
        const [dx, dy] = x1 === x2 ? [0, 3] : [3, 0];
        return <path key={bit} d={`M${x1 + dx} ${y1 + dy}L${x2 - dx} ${y2 - dy}`} stroke="currentColor" strokeWidth={4} strokeLinecap="round" style={tone(bit)} />;
      })}
      <circle cx={2.5 * C} cy={b} r={2.5} fill="currentColor" style={tone(7)} />
    </>
  );
}

function Picture({ part, words }: { part: CircuitComponent; words: number[] }) {
  const { columns, rows } = screenSize(part.props);
  const p = PIXEL * C;
  return (
    <g transform={`translate(${PICTURE.x * C} ${PICTURE.y * C})`}>
      <rect width={columns * p} height={rows * p} fill={v("bench")} />
      <path d={litPixels(words, part.props).map((n) => `M${(n % columns) * p} ${Math.floor(n / columns) * p}h${p}v${p}h${-p}z`).join("")} fill={v("signal-high")} />
    </g>
  );
}

function PortNames({ part }: { part: CircuitComponent }) {
  if (part.kind !== "custom" && part.kind !== "dff" && !isMemory(part.kind) && !isFielded(part.kind)) return null;
  const layout = layoutOf(part);
  const ranges = fieldRanges(part.props.fields ?? DEFAULT_FIELDS);
  const nameOf = (port: string) =>
    part.kind === "custom"
      ? pinLabel(part.definition, port)
      : part.kind === "dff"
        ? ({ d: "D", q: "Q" }[port] ?? "")
        : isMemory(part.kind)
          ? ({ addr: "A", din: "D", we: "WE", out: "Q" }[port] ?? "")
          : /^f\d+$/.test(port)
            ? ranges[Number(port.slice(1))]
            : "";
  const inset = 0.3 * C;
  return Object.entries({ ...layout.inputs, ...layout.outputs }).map(([port, p]) => {
    const name = nameOf(port);
    if (!name) return null;
    const left = p.x === 0;
    return (
      <Text key={port} x={(part.position.x + p.x) * C + (left ? inset : -inset)} y={(part.position.y + p.y) * C} anchor={left ? "start" : "end"}>
        {name}
      </Text>
    );
  });
}

/** One part: its body, ports, value and caption. `selected` outlines it as the editor does. */
export function Part({ part, state, screen, selected = false, caption = true }: { part: CircuitComponent; state: State; screen?: number[]; selected?: boolean; caption?: boolean }) {
  const local = layoutOf({ ...part, rotation: 0 });
  const { width, height } = layoutOf(part);
  const [x, y] = [part.position.x * C, part.position.y * C];
  const bits = widthOf(part);
  const name = part.props.label ?? (part.kind === "custom" ? definitionName(part.definition) : undefined);
  const port = { switch: "out", keyboard: "out", dff: "q", led: "in" }[part.kind as string];
  const wide = part.kind === "keyboard" || (port !== undefined && bits > 1);
  const shown = port && state.ports[part.id]?.[port];
  return (
    <g>
      <g transform={`translate(${x + (width * C) / 2} ${y + (height * C) / 2}) rotate(${part.rotation}) translate(${(-local.width * C) / 2} ${(-local.height * C) / 2})`}>
        <Shape part={part} state={state} screen={screen} />
        {Object.entries(local.inputs).map(([id, p]) => (
          <circle key={id} cx={p.x * C} cy={p.y * C} r={4} fill={v("bench")} stroke={v("ink-muted")} strokeWidth={1.5} />
        ))}
        {Object.entries(local.outputs).map(([id, p]) => (
          <circle key={id} cx={p.x * C} cy={p.y * C} r={4} fill={v("ink-muted")} />
        ))}
      </g>
      {wide && (
        <Text x={x + (width * C) / 2} y={y + (height * C) / 2} fill={v("signal-bus")}>
          {shown === undefined ? "--" : hex(shown as number, bits)}
        </Text>
      )}
      {isMemory(part.kind) && part.kind !== "screen" && (
        <Text x={x + (width * C) / 2} y={y + (height * C) / 2}>{`${2 ** (part.props.addressWidth ?? DEFAULT_ADDRESS)}×${bits}`}</Text>
      )}
      <PortNames part={part} />
      {name && caption && (
        <Text x={x + (width * C) / 2} y={y + height * C + 9} base="hanging" halo>
          {name}
        </Text>
      )}
      {selected && <rect x={x - 4} y={y - 4} width={width * C + 8} height={height * C + 8} rx={3} fill="none" stroke={v("select")} strokeWidth={2} />}
    </g>
  );
}

export function Wires({ circuit, state, only }: { circuit: Circuit; state: State; only?: (id: string) => boolean }) {
  const paths = routesOf(circuit);
  const tone = (wire: string) => {
    const bits = state.widths[wire] ?? 1;
    const lit = bits === 1 && !!state.wires[wire];
    return { bits, lit, color: bits > 1 ? v("signal-bus") : lit ? v("signal-high") : v("signal-low"), width: bits > 1 ? 5 : lit ? 3 : 2 };
  };
  const tags = labelTags(circuit);
  const onJunction = new Map(circuit.wires.flatMap((w) => [endOwner(w.from), endOwner(w.to)].map((o) => [o, w.id])));
  return (
    <>
      {circuit.wires.map((w) => {
        const points = paths.get(w.id);
        if (!points || (only && !only(w.id))) return null;
        const { bits, color, width } = tone(w.id);
        const [a, b] = points;
        const m = bits > 1 && a && b ? { x: ((a.x + b.x) / 2) * C, y: ((a.y + b.y) / 2) * C, across: a.y === b.y ? [4, -8] : [8, -4] } : null;
        return (
          <g key={w.id}>
            <path d={`M${points.map((p) => `${p.x * C} ${p.y * C}`).join("L")}`} fill="none" stroke={color} strokeLinecap="round" strokeLinejoin="round" style={{ strokeWidth: `calc(var(--bold, 1) * ${width}px)` }} />
            {m && (
              <>
                <path d={`M${m.x - m.across[0]!} ${m.y - m.across[1]!}L${m.x + m.across[0]!} ${m.y + m.across[1]!}`} stroke={v("signal-bus")} strokeWidth={1.5} strokeLinecap="round" />
                <Text x={m.x + 6} y={m.y - 6} anchor="start" base="auto" fill={v("signal-bus")}>
                  {bits}
                </Text>
              </>
            )}
          </g>
        );
      })}
      {circuit.junctions.map((j) => {
        const wire = onJunction.get(j.id);
        if (only && !(wire && only(wire))) return null;
        const color = wire ? tone(wire).color : v("signal-low");
        const [x, y] = [j.position.x * C, j.position.y * C];
        const side = tags.get(j.id)?.side ?? "right";
        const w = (j.name?.length ?? 0) * 6.6 + 6;
        const [bx, by] = side === "right" ? [x + 5, y - 9] : side === "left" ? [x - 5 - w, y - 9] : side === "below" ? [x - w / 2, y + 5] : [x - w / 2, y - 23];
        return (
          <g key={j.id}>
            <circle cx={x} cy={y} r={j.name ? 3 : 4} fill={color} />
            {j.name && (
              <>
                <rect x={bx} y={by} width={w} height={18} rx={3} fill={v("bench")} stroke={color} strokeWidth={1.5} />
                <Text x={bx + w / 2} y={by + 9} fill={v("ink")}>
                  {j.name}
                </Text>
              </>
            )}
          </g>
        );
      })}
    </>
  );
}

/** The sheet's titled regions, in cells: every part and wire is in exactly one (checked: no wire crosses). */
export const REGIONS = [
  [0, 0],
  [48, 0],
  [96, 0],
  [0, 44],
  [48, 44],
  [96, 44],
  [0, 88],
  [48, 88],
].map(([x, y]) => ({ x: x! - 3, y: y! - 3, w: x === 96 ? 46 : 48, h: 44 }));
const inside = (r: View, p: { x: number; y: number }) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
/** One region of the CPU, as a tile. */
export const Region = memo(function Region({ n, state }: { n: number; state: State }) {
  const r = REGIONS[n]!;
  const owned = new Set([...CPU.components, ...CPU.junctions].filter((c) => inside(r, c.position)).map((c) => c.id));
  const wires = new Set(CPU.wires.filter((w) => owned.has(endOwner(w.from))).map((w) => w.id));
  return <Sheet circuit={CPU} state={state} view={r} width={r.w * C} parts={(id) => owned.has(id)} wires={(id) => wires.has(id)} notes={(id) => inside(r, CPU.notes.find((note) => note.id === id)!.position)} />;
});

/** A wire's route, by the ports it joins ("part.port"), in cells. */
export function routeOf(circuit: Circuit, from: string, to: string) {
  const name = (end: Circuit["wires"][number]["from"]) => ("port" in end ? `${end.component}.${end.port}` : `@${end.junction}`);
  const wire = circuit.wires.find((w) => name(w.from) === from && name(w.to) === to);
  const route = wire && routesOf(circuit).get(wire.id);
  if (!route) throw new Error(`no wire ${from} > ${to}`);
  return route;
}

/** The whole CPU at 16 px a cell; drawn again only when what it shows changes. */
export const CPU_VIEW = { x: -3, y: -3, w: 142, h: 132 };
export const CpuSheet = memo(
  function CpuSheet({ state, screen, hide, bare }: { state: State; screen: number[]; look: string; hide?: string[]; bare?: string[] }) {
    return <Sheet circuit={CPU} state={{ ...state, screen }} view={CPU_VIEW} width={CPU_VIEW.w * C} parts={(id) => !hide?.includes(id)} bare={bare} />;
  },
  (a, b) => a.look === b.look && a.hide?.join() === b.hide?.join() && a.bare?.join() === b.bare?.join(),
);

/** A sheet seen through `view` (in cells), drawn `width` pixels wide. Its height follows the view. */
export function Sheet({ circuit, state, view, width, grid = true, parts = () => true, wires, notes = () => true, bare, selected, children }: { circuit: Circuit; state: State; view: View; width: number; grid?: boolean; parts?: (id: string) => boolean; wires?: (id: string) => boolean; notes?: (id: string) => boolean; bare?: string[]; selected?: string; children?: ReactNode }) {
  return (
    <svg viewBox={`${view.x * C} ${view.y * C} ${view.w * C} ${view.h * C}`} width={width} height={(width * view.h) / view.w} style={{ display: "block", overflow: "visible" }}>
      {grid && (
        <>
          <defs>
            <pattern id="dots" width={C} height={C} x={-C / 2} y={-C / 2} patternUnits="userSpaceOnUse">
              <circle cx={C / 2} cy={C / 2} r={1} fill={v("bench-grid")} />
            </pattern>
          </defs>
          <rect x={(view.x - view.w) * C} y={(view.y - view.h) * C} width={3 * view.w * C} height={3 * view.h * C} fill="url(#dots)" />
        </>
      )}
      {circuit.notes?.filter((n) => notes(n.id)).map((n) => (
        <text key={n.id} x={n.position.x * C} y={n.position.y * C + 12} style={{ font: "500 13px var(--font-mono)", fill: v("ink") }}>
          {n.text}
        </text>
      ))}
      <Wires circuit={circuit} state={state} only={wires} />
      {circuit.components.filter((c) => parts(c.id)).map((c) => (
        <Part key={c.id} part={c} state={state} screen={state.screen} selected={c.id === selected} caption={!bare?.includes(c.id)} />
      ))}
      {children}
    </svg>
  );
}
