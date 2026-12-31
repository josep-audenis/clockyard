import { Fragment, useEffect, useId, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { definitionName, definitionsVersion, layoutOf } from "../canvas/layout";
import { lookInside, lookOut, mountCanvas, useCanvasHints, viewControls, whyNotInside } from "../canvas/scene";
import {
  contains,
  endOwner,
  fieldsProblem,
  hex,
  DEFAULT_ADDRESS,
  DEFAULT_INPUTS,
  isFielded,
  isMemory,
  isSetRef,
  MAX_ADDRESS,
  MAX_COLUMNS,
  MAX_INPUTS,
  takesInputs,
  screenSize,
  setRef,
  pixelsOn,
  MAX_SOURCE,
  takesWidth,
  widthOf,
  MAX_LABEL,
  MAX_NOTE,
  MAX_NOTES,
  MAX_WIDTH,
  noteSize,
  maxValue,
  markedRow,
  normalizeNotes,
  notesInOrder,
  parseValue,
  pinsOf,
  project,
  showValue,
  type Circuit,
  type CircuitComponent,
  type CircuitDocument,
  type Definition,
  type InstructionSet,
  type Junction,
  type ComponentKind,
  type PartKind,
  type SetRef,
  type SheetNote,
} from "../editor/document";
import { withContents } from "../editor/blueprints";
import { BINDING, bindingName } from "../editor/buttons";
import { deleteRefusal, liveDefinitions, liveWatches, located, LOOKING, mainCircuit, MAX_WATCHES, shownCircuit, shownPrefix, useEditor, type EditorState } from "../editor/store";
import { assemble, check, checkTable, connectEngine, control, disassemble, readMemory, setDeltas, setSpeed, setUntil, SPEEDS, useSim, type Loaded } from "../simulation/sync";
import { cut, cutAll, cutSorted } from "../simulation/paths";
import type { AsmError, Diagnostic, Isa, Report, Table } from "../simulation/protocol";
import { WAVE_STRIDE } from "../simulation/protocol";
import { MAX_DOCUMENT_BYTES, parseDocument, serializeDocument } from "../storage/file";
import { benchOf, CHALLENGES, findChallenge, reportText, starterDocument, type ChallengeEntry } from "../storage/challenges";
import { EXAMPLES, exampleDocument } from "../storage/examples";
import { libraryKey } from "../storage/projects";
import { LINK_KEY, linkFragment, readLinkFragment } from "../storage/link";
import { Icon, PartGlyph, type IconName } from "./icons";
import { AsmErrors, InstructionSets, setNames } from "./InstructionSets";
import {
  clearProgress,
  connectStorage,
  currentDocument,
  deleteProject,
  libraryDocument,
  recordPass,
  removeFromLibrary,
  saveToLibrary,
  newCircuit,
  openDocument,
  openProject,
  replacingIsSafe,
  useProjects,
} from "../storage/persist";

/** `label` is not a part: it places a named junction (ADR 0015). */
/** A parts-panel tile; `width` arms the part that wide (a Register is an 8-bit D flip-flop). */
type Part = { kind: ComponentKind | "label" | "note"; name: string; key?: string; width?: number };
// Shortcut letters follow the design system's PartTile spec.
const LIBRARY: { title: string; parts: Part[] }[] = [
  {
    title: "Inputs",
    parts: [
      { kind: "switch", name: "Switch", key: "S" },
      // The global clock (ADR 0017).
      { kind: "clock", name: "Clock" },
      // Devices (ADR 0021): the key held down, as an 8-bit code.
      { kind: "keyboard", name: "Keyboard" },
      // ADR 0038: 1 while held, by pointer, touch or its key.
      { kind: "button", name: "Push button" },
    ],
  },
  {
    title: "Outputs",
    parts: [
      { kind: "led", name: "LED", key: "L" },
      { kind: "seg7", name: "Seven-segment" },
      // A 32 × 32 picture: 128 words of 8 pixels.
      { kind: "screen", name: "Screen", width: 8 },
    ],
  },
  {
    title: "Gates",
    parts: [
      // In columns: each gate above its inverse.
      { kind: "and", name: "AND", key: "A" },
      { kind: "or", name: "OR", key: "O" },
      { kind: "xor", name: "XOR", key: "X" },
      { kind: "nand", name: "NAND" },
      { kind: "nor", name: "NOR" },
      { kind: "xnor", name: "XNOR" },
      { kind: "not", name: "NOT", key: "N" },
      // ADR 0035: drives its output only while enabled, so several can share one wire.
      { kind: "tri", name: "Tri-state buffer" },
    ],
  },
  {
    // A bus taken apart into fields, or fields joined into a bus (ADR 0014).
    title: "Wiring",
    parts: [
      { kind: "split", name: "Splitter" },
      { kind: "merge", name: "Merger" },
      // A net label: junctions with the same name on a sheet are one net (ADR 0015).
      { kind: "label", name: "Label" },
      // ADR 0038: text on the sheet, which the engine never sees.
      { kind: "note", name: "Text" },
    ],
  },
  {
    // One sized flip-flop kind; a register is a wide one (ADR 0017).
    title: "Memory",
    parts: [
      { kind: "dff", name: "D flip-flop" },
      { kind: "dff", name: "Register", width: 8 },
      // ADR 0018: 8-bit words, 8 address bits.
      { kind: "rom", name: "ROM", width: 8 },
      { kind: "ram", name: "RAM", width: 8 },
    ],
  },
];
/** Each kind's name: its first tile's (a D flip-flop's, not a Register's). */
const NAMES = new Map<string, string>();
for (const { kind, name } of LIBRARY.flatMap(({ parts }) => parts)) if (!NAMES.has(kind)) NAMES.set(kind, name);
/** What a part is called: its kind (a wide D flip-flop is a register), or for a custom component its definition's name. */
const kindName = (part: Pick<CircuitComponent, "kind" | "definition" | "props">) =>
  part.kind === "custom"
    ? (definitionName(part.definition) ?? "Component")
    : part.kind === "dff" && (part.props.width ?? 1) > 1
      ? "Register"
      : NAMES.get(part.kind);
const SHORTCUTS = new Map(LIBRARY.flatMap(({ parts }) => parts.flatMap(({ kind, key }) => (key ? [[key, kind] as const] : []))));
/** The platform's name for the shortcut modifier (design system Kbd rule). */
const MOD = navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl";
/** A toolbar or canvas control: a glyph, usually a label, and a tip shown on hover and keyboard focus. */
function ToolButton({
  icon,
  label,
  tip,
  iconOnly = false,
  unavailable = false,
  className = "",
  onClick,
  ...rest
}: {
  icon: IconName;
  label: string;
  tip: string;
  iconOnly?: boolean;
  /** Not usable now, but still focusable, so the tip can say why. */
  unavailable?: boolean;
} & ComponentProps<"button">) {
  const tipId = useId();
  return (
    <button
      type="button"
      className={`button button-quiet ${className}`}
      aria-label={iconOnly ? label : undefined}
      aria-describedby={tipId}
      aria-disabled={unavailable || undefined}
      onClick={unavailable ? undefined : onClick}
      {...rest}
    >
      <Icon name={icon} />
      {!iconOnly && <span className="button-label">{label}</span>}
      {/* Out of the accessibility tree, so the name stays the label; read as the button's description. */}
      <span id={tipId} className="tip" aria-hidden="true" onClick={(e) => e.stopPropagation()}>
        {tip}
      </span>
    </button>
  );
}

/** What the editor last did that shows only on the canvas or elsewhere: said once by the status bar's quiet region. */
const useAnnouncement = create<{ text: string }>(() => ({ text: "" }));
const announce = (text: string) => useAnnouncement.setState({ text });

/** The panes F6 steps through, in the order they sit on screen. */
const PANES = [".toolbar", ".parts", "main", ".waves", ".inspector"];

/** Hands the keyboard to the canvas: a field being typed in commits, and part and canvas keys work next. */
const focusCanvas = () => document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
/** Whether a key press is the canvas's: with focus on it, or on nothing. Keys on a focused control stay that control's (WCAG 2.1.4). */
const onCanvas = (target: EventTarget | null) => target === document.body || (target instanceof Element && target.matches("main"));

/**
 * When a key press removes or disables the control that has focus (Undo with nothing left, a deleted row, a closed
 * sheet), focus moves to its nearest neighbour in the same pane instead of falling back to the page.
 */
function keepFocus() {
  const from = document.activeElement;
  const pane = from?.closest(".waves, .toolbar, .parts, .inspector");
  if (!(from instanceof HTMLElement) || !pane) return;
  const stops = [...pane.querySelectorAll<HTMLElement>("button, input, select, textarea, [tabindex='0']")];
  const at = stops.indexOf(from);
  const usable = (el: HTMLElement) => el.isConnected && !el.matches(":disabled") && el.offsetParent !== null;
  const rescue = () => {
    if (usable(from) || (document.activeElement !== document.body && document.activeElement !== from)) return;
    const next = [...stops.slice(at + 1), ...stops.slice(0, at).reverse()].find(usable);
    if (next) next.focus();
    else focusPane(pane.matches(".waves") ? "main" : ".inspector");
  };
  requestAnimationFrame(rescue);
  // Deleting a project finishes after its storage does.
  setTimeout(rescue, 250);
}

/** Moves the keyboard to a pane. A pane is a stop for this only: Tab and clicks pass over it again afterwards. */
function focusPane(selector: string) {
  const pane = document.querySelector<HTMLElement>(selector);
  if (!pane) return;
  if (pane.tagName !== "MAIN") {
    pane.tabIndex = -1;
    pane.addEventListener("blur", () => pane.removeAttribute("tabindex"), { once: true });
  }
  pane.focus();
}

export function App() {
  useEffect(() => connectEngine(), []);
  // Escape hides an open tip (WCAG 1.4.13), and using a control hides its tip, until the pointer leaves it or focus moves.
  useEffect(() => {
    const root = document.documentElement;
    let tipped: Element | null = null;
    const hide = () => {
      tipped = document.querySelector(".button:hover");
      root.setAttribute("data-tips-off", "");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter" || e.key === " ") hide();
      if (e.key === "Enter") keepFocus();
      if (e.key !== "F6" || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      // Only the panes on screen: the waveform panel shows while something is watched.
      const panes = PANES.filter((pane) => document.querySelector(pane));
      const at = panes.findIndex((pane) => document.activeElement?.closest(pane));
      // From outside every pane, forward starts at the first and back at the last.
      const from = at >= 0 ? at : e.shiftKey ? 0 : -1;
      focusPane(panes[(from + (e.shiftKey ? -1 : 1) + panes.length) % panes.length] ?? "main");
    };
    const show = (e: Event) => {
      if (e.type === "focusin" || !(e.target instanceof Element) || e.target.closest(".button") !== tipped) root.removeAttribute("data-tips-off");
    };
    // A click on a button leaves the keyboard with the canvas, as a press on the canvas does. Tab still reaches every button.
    const keepKeys = (e: MouseEvent) => {
      if (!(e.target instanceof Element) || !e.target.closest("button") || e.target.closest("dialog")) return;
      e.preventDefault();
      // Not focusCanvas: after a click the canvas should not show the keyboard's ring.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    };
    // Space acts when it is released.
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === " ") keepFocus();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("pointerdown", hide);
    window.addEventListener("mousedown", keepKeys);
    window.addEventListener("pointerover", show);
    window.addEventListener("focusin", show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("pointerdown", hide);
      window.removeEventListener("mousedown", keepKeys);
      window.removeEventListener("pointerover", show);
      window.removeEventListener("focusin", show);
    };
  }, []);
  // Projects in this browser (ADR 0029); a link in the address opens instead of the last project.
  useEffect(() => {
    let stop: (() => void) | undefined;
    let gone = false;
    const reopen = !new URLSearchParams(window.location.hash.slice(1)).has(LINK_KEY);
    void connectStorage({ reopen }).then((disconnect) => (gone ? disconnect() : (stop = disconnect)));
    return () => {
      gone = true;
      stop?.();
    };
  }, []);

  return (
    <div className="shell">
      <header className="toolbar">
        <div className="toolbar-start">
          <h1 className="wordmark">
            <a href="../" title="About Clockyard" onClick={(e) => mayLeave() || e.preventDefault()}>
              {/* The mark inline on tokens so it follows the theme; fixed-ink copies live in docs/assets. */}
              <svg viewBox="0 0 64 64" width="24" height="24" aria-hidden="true">
                <rect width="64" height="64" rx="6" fill="var(--bench)" stroke="var(--line)" strokeWidth="2" />
                <path d="M44 48H16" fill="none" stroke="var(--signal-low)" strokeWidth="5" strokeLinecap="round" />
                <path d="M16 48V16H47" fill="none" stroke="var(--signal-high)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="48" cy="16" r="5.5" fill="var(--signal-high)" />
                <circle cx="48" cy="48" r="4.5" fill="var(--bench)" stroke="var(--signal-low)" strokeWidth="3" />
              </svg>
              <span className="wordmark-name">Clockyard</span>
            </a>
          </h1>
          <span className="toolbar-sep" aria-hidden="true" />
          <ProjectTitle />
          <Breadcrumb />
        </div>
        <div className="transport">
          <RunControls />
        </div>
        <ToolbarEnd />
      </header>
      <div className="workspace">
        <PartsLibrary />
        <div className="canvas-column">
          <Canvas />
          <WavePanels />
        </div>
        <Inspector />
      </div>
      <StatusBar />
    </div>
  );
}

/**
 * History, files and help. On a wide window they sit at the toolbar's right; on a narrow one the same controls fold
 * into a menu behind More, so the toolbar keeps one row. They are one element either way: a popover CSS shows inline.
 */
function ToolbarEnd() {
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = menu.current;
    if (!element) return;
    // Opened as a menu: focus goes to its first control. Choosing a file action closes it.
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === "open") element.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    };
    // Widened past the menu's breakpoint while open: close it, so its controls go back into the toolbar.
    const narrow = window.matchMedia("(max-width: 800px)");
    const onWiden = () => !narrow.matches && element.matches(":popover-open") && element.hidePopover();
    element.addEventListener("toggle", onToggle);
    narrow.addEventListener("change", onWiden);
    return () => {
      element.removeEventListener("toggle", onToggle);
      narrow.removeEventListener("change", onWiden);
    };
  }, []);
  return (
    <>
      <div
        ref={menu}
        id="toolbar-more"
        className="toolbar-end"
        popover="auto"
        onClick={(e) => {
          const chosen = e.target instanceof Element && e.target.closest(".file-actions .button, .toolbar-help");
          if (chosen && menu.current?.matches(":popover-open")) menu.current.hidePopover();
        }}
      >
        <HistoryControls />
        <span className="toolbar-sep" aria-hidden="true" />
        <FileActions />
        <span className="toolbar-sep" aria-hidden="true" />
        <ShortcutsHelp />
      </div>
      <ToolButton icon="more" label="More" tip="Undo, files and shortcuts" iconOnly className="button-icon toolbar-more tip-end" popoverTarget="toolbar-more" />
    </>
  );
}

/** Asks before an opened file or link replaces a circuit that has parts, unless it is saved in this browser (ADR 0029). */
function mayReplace(): boolean {
  return replacingIsSafe() || mayDiscard("Replace the current circuit? Changes since your last export will be lost.");
}

/** Asks before the wordmark leaves the editor, unless the circuit is saved in this browser and its last save worked. */
function mayLeave(): boolean {
  return (replacingIsSafe() && !useProjects.getState().error) || mayDiscard("Leave the editor? Unsaved changes will be lost.");
}

/** True when the circuit has nothing to lose, or the person agrees to lose it. */
function mayDiscard(question: string): boolean {
  const state = useEditor.getState();
  const losing = mainCircuit(state).components.length > 0 || state.definitions.length > 0 || state.instructionSets.length > 0 || normalizeNotes(state.metadata.notes ?? "") !== "";
  return !losing || window.confirm(question);
}

/** The open project's name (ADR 0029), edited in place; Enter or leaving the field keeps it, Escape does not. */
function ProjectName({ saved }: { saved: string }) {
  const [draft, setDraft] = useState(saved);
  const cancelled = useRef(false);
  return (
    <input
      className="project-name type-label"
      aria-label="Project name"
      value={draft}
      size={Math.max(draft.length, 8)}
      maxLength={64}
      spellCheck={false}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") focusCanvas();
        if (e.key === "Escape") {
          cancelled.current = true;
          focusCanvas();
        }
      }}
      onBlur={() => {
        if (!cancelled.current && draft !== saved) useEditor.getState().rename(draft);
        cancelled.current = false;
        setDraft(saved);
      }}
    />
  );
}

function ProjectTitle() {
  const name = useEditor((s) => s.metadata.name);
  // A challenge's project is named after the component it builds: on that sheet the path already says it.
  const repeated = useEditor((s) => s.sheet !== null && s.definitions.find((d) => d.id === s.sheet)?.name === name);
  if (repeated) return null;
  return <ProjectName key={name} saved={name} />;
}

/** Above this, Copy link warns that some apps cut links (ADR 0024). */
const LONG_LINK = 8000;

function FileActions() {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // A link the clipboard refused, shown to copy by hand.
  const [manual, setManual] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const report = (message: string | null, isError = false) => {
    setError(isError ? message : null);
    setNotice(isError ? null : message);
    setManual(null);
  };
  // A message about one sheet does not follow you to another.
  const sheet = useEditor((s) => s.sheet);
  const shownSheet = useRef(sheet);
  useEffect(() => {
    if (shownSheet.current === sheet) return;
    shownSheet.current = sheet;
    setError(null);
    setNotice(null);
    setManual(null);
  }, [sheet]);

  // A circuit in the address's fragment (ADR 0024): opened as Import opens a file, on load and when
  // the fragment changes in this tab, then removed from the address either way.
  useEffect(() => {
    // Only the newest open loads: a later fragment change, or this effect's cleanup, makes earlier ones stale.
    let latest = 0;
    const open = async (asking: boolean) => {
      const me = ++latest;
      const result = await readLinkFragment(window.location.hash);
      if (me !== latest || result === null) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      if (!result.ok) return report(`Could not open the link: ${result.error}`, true);
      if (asking && !mayReplace()) return;
      if (await openDocument(result.document)) announce(`Opened ${result.document.metadata.name}.`);
      report(null);
    };
    void open(false);
    const changed = () => void open(true);
    window.addEventListener("hashchange", changed);
    return () => {
      latest = -1;
      window.removeEventListener("hashchange", changed);
    };
  }, []);

  const exportFile = () => {
    const saved = currentDocument();
    const url = URL.createObjectURL(new Blob([serializeDocument(saved)], { type: "application/json" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `${slug(saved.metadata.name)}.clockyard.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url));
    report(null);
  };

  const copyLink = async () => {
    const { origin, pathname, search } = window.location;
    let link: string;
    try {
      link = `${origin}${pathname}${search}#${await linkFragment(currentDocument())}`;
    } catch (cause) {
      return report(`Could not make a link: ${cause instanceof Error ? cause.message : String(cause)}`, true);
    }
    const size = `${link.length.toLocaleString("en")} characters. Anyone with it can read the whole circuit.`;
    const long = link.length > LONG_LINK ? " Some apps cut links this long; a file from Export is safer." : "";
    try {
      await navigator.clipboard.writeText(link);
      report(`Link copied, ${size}${long}`);
    } catch {
      report(`Copy this link by hand, ${size}${long}`);
      setManual(link);
    }
  };

  const importFile = async (file: File) => {
    if (file.size > MAX_DOCUMENT_BYTES) return report(`Could not open ${file.name}: it is too large to be a Clockyard circuit.`, true);
    const result = parseDocument(await file.text());
    if (!result.ok) return report(`Could not open ${file.name}: ${result.error}`, true);
    if (!mayReplace()) return;
    if (await openDocument(result.document)) announce(`Opened ${result.document.metadata.name}.`);
    report(null);
  };

  return (
    <div className="file-actions">
      {/* Floats under the toolbar, so a long message is read whole and moves nothing. */}
      {createPortal(
      <div className="file-messages">
        {error && (
          <span className="file-error type-label" role="alert" title={error}>
            {error}
          </span>
        )}
        {/* Announced, but not a second status region next to the status bar's. */}
        <span className="file-notice type-label" aria-live="polite" title={notice ?? undefined}>
          {notice}
        </span>
        {manual && (
          <input className="input file-link" readOnly value={manual} aria-label="Link to this circuit" onFocus={(e) => e.target.select()} />
        )}
        {(error || notice) && (
          <button
            type="button"
            className="button button-quiet button-icon"
            aria-label="Dismiss"
            onClick={() => report(null)}
          >
            <Icon name="close" />
          </button>
        )}
      </div>,
        document.body,
      )}
      <ToolButton icon="import" label="Import" tip="Open a circuit from a file" onClick={() => picker.current?.click()} />
      <ToolButton icon="export" label="Export" tip="Save this circuit as a file" onClick={exportFile} />
      <ToolButton
        icon="link"
        label="Copy link"
        className="tip-end"
        tip="Copy a link that opens this circuit. Anyone with the link can read the whole circuit."
        onClick={() => void copyLink()}
      />
      <input
        ref={picker}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="import-file"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = ""; // so picking the same file again still fires
          if (file) void importFile(file);
        }}
      />
    </div>
  );
}

const slug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "circuit";

function PartsLibrary() {
  const armed = useEditor((s) => s.armed);
  const arm = useEditor((s) => s.arm);
  const armedLabel = useEditor((s) => s.armedLabel);
  const armedNote = useEditor((s) => s.armedNote);
  const armedWidth = useEditor((s) => s.armedWidth);
  const armLabel = useEditor((s) => s.armLabel);
  const armedDefinition = useEditor((s) => s.armedDefinition);
  const armChip = useEditor((s) => s.armChip);
  const sheet = useEditor((s) => s.sheet);
  const looking = useEditor(isLooking);
  // Names and nesting only: the open sheet's own contents never change which chips may go on it.
  const definitions = useEditor((s) => s.definitions);
  // On a definition's sheet, neither it nor anything containing it may be placed: that would contain itself.
  const chips = definitions.filter((d) => !sheet || !contains(definitions, d.id, sheet));
  // The chip whose delete was refused; the reason is kept current, and goes once it no longer holds.
  const [refused, setRefused] = useState<string | null>(null);
  const error = useEditor((s) => (refused ? deleteRefusal(s, refused) : null));
  // The component library (ADR 0029), where the browser keeps storage.
  const stored = useProjects((s) => s.available === true);
  const [kept, setKept] = useState<string | null>(null);
  // One save at a time, so a double click cannot ask twice or save twice.
  const keeping = useRef(false);
  const keep = async (name: string, id: string) => {
    if (keeping.current) return;
    keeping.current = true;
    setKept(null);
    const replacing = useProjects.getState().library.some((e) => e.id === libraryKey(name));
    if (!replacing || window.confirm(`Replace ${name} in your library? Projects that already added it keep their copy.`)) {
      if (await saveToLibrary(id)) setKept(`${name} ${replacing ? "replaced" : "saved"} in your library.`);
    }
    keeping.current = false;
  };
  const tab = useLibrary((s) => s.tab);
  const baseId = useId();
  // One stop for the whole palette: Tab enters on the last tile used, arrow keys move between tiles.
  const [rove, setRove] = useState(0);
  const onPaletteKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const tiles = [...e.currentTarget.querySelectorAll<HTMLElement>(".part-tile")];
    const at = tiles.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + 3, ArrowUp: at - 3, Home: 0, End: tiles.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    tiles[Math.min(Math.max(to, 0), tiles.length - 1)]?.focus();
  };
  const onTabKey = (e: ReactKeyboardEvent) => {
    const at = TABS.findIndex(([id]) => id === tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: TABS.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const next = TABS[(to + TABS.length) % TABS.length]?.[0] ?? "parts";
    useLibrary.setState({ tab: next });
    document.getElementById(`${baseId}-tab-${next}`)?.focus();
  };
  const panelProps = (id: LibraryTab) => ({
    role: "tabpanel",
    id: `${baseId}-panel-${id}`,
    "aria-labelledby": `${baseId}-tab-${id}`,
    hidden: tab !== id,
  });
  const deleteChip = (id: string, name: string) => {
    setRefused(id);
    if (deleteRefusal(useEditor.getState(), id) || !window.confirm(`Delete the component ${name}? This cannot be undone.`)) return;
    useEditor.getState().deleteDefinition(id);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Only while the canvas has the keyboard: a letter typed on a focused control does not arm a part.
      if (e.ctrlKey || e.metaKey || e.altKey || !onCanvas(e.target) || document.querySelector("dialog[open]")) return;
      const kind = SHORTCUTS.get(e.key.toUpperCase());
      if (kind && kind !== "label" && kind !== "note") useEditor.getState().arm(kind);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <aside className="parts" aria-label="Parts">
      <div className="library-nav" role="tablist" aria-label="Library" onKeyDown={onTabKey}>
        {TABS.map(([id, label]) => (
          <button
            key={id}
            id={`${baseId}-tab-${id}`}
            type="button"
            role="tab"
            className="library-link type-label"
            aria-selected={id === tab}
            aria-controls={`${baseId}-panel-${id}`}
            tabIndex={id === tab ? 0 : -1}
            onClick={() => showTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div {...panelProps("parts")}>
      {looking && <p className="field-hint look-only-hint">{LOOKING}</p>}
      <fieldset className="look-only" disabled={looking}>
      <div className="palette" role="toolbar" aria-label="Part palette" onKeyDown={onPaletteKey}>
        {LIBRARY.map(({ title, parts }) => (
          <section key={title} className="panel" role="group" aria-labelledby={`${baseId}-${title}`}>
            <h2 id={`${baseId}-${title}`} className="type-heading panel-title">
              {title}
            </h2>
            <div className="part-grid">
              {parts.map(({ kind, name, key, width = 1 }) => (
                <button
                  key={name}
                  type="button"
                  className="part-tile type-label"
                  aria-pressed={kind === "label" ? armedLabel : kind === "note" ? armedNote : armed === kind && armedWidth === width}
                  aria-keyshortcuts={key}
                  tabIndex={tileIndex.get(name) === rove ? 0 : -1}
                  onFocus={() => setRove(tileIndex.get(name) ?? 0)}
                  onClick={(e) => {
                    // From the keyboard there is no pointer to place with: the part goes straight onto the sheet.
                    if (e.detail === 0) placeFromKeyboard(kind, width);
                    else if (kind === "label") armLabel(!armedLabel);
                    else if (kind === "note") useEditor.getState().armNote(!armedNote);
                    else arm(armed === kind && armedWidth === width ? null : kind, width);
                  }}
                >
                  <PartGlyph name={name} />
                  <span className="part-name">{name}</span>
                  {key && <kbd className="kbd">{key}</kbd>}
                </button>
              ))}
            </div>
          </section>
        ))}
        <p className="type-caption parts-hint">Pick a part or press its key, then click the canvas to place it. Esc cancels.</p>
      </div>
      </fieldset>
      <section className="panel" data-section="chips">
        <h2 className="type-heading panel-title">Chips</h2>
        {chips.length === 0 ? (
          <p className="type-caption parts-empty">
            Select a circuit with labelled switches and LEDs, then use Make component in the inspector, or add components from an example or a file.
          </p>
        ) : (
          <ul className="chip-list">
            {chips.map((d) => {
              const on = armed === "custom" && armedDefinition === d.id;
              return (
                <li key={d.id} className="chip-row">
                  <button
                    type="button"
                    className="part-tile type-label"
                    aria-pressed={on}
                    disabled={looking}
                    onClick={(e) => (e.detail === 0 ? placeFromKeyboard("custom", 1, d.id) : on ? arm(null) : armChip(d.id))}
                  >
                    <PartGlyph />
                    <span className="part-name">{d.name}</span>
                  </button>
                  {stored && (
                    <button
                      type="button"
                      className="chip-delete chip-save type-label"
                      aria-label={`Save ${d.name} to your library`}
                      title={`Save ${d.name} to your library, with the components it contains`}
                      onClick={() => void keep(d.name, d.id)}
                    >
                      <Icon name="bookmark" size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="chip-delete type-label"
                    aria-label={`Delete ${d.name}`}
                    title={`Delete ${d.name}`}
                    onClick={() => deleteChip(d.id, d.name)}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {error && (
          <p className="field-hint field-error" role="alert">
            {error}
          </p>
        )}
        {stored && (
          <p className="field-hint" aria-live="polite">
            {kept}
          </p>
        )}
        <AddComponents />
      </section>
      </div>
      <div {...panelProps("projects")}>
        <ProjectsPanel />
      </div>
      <div {...panelProps("learn")}>
        <ExampleList />
        <ChallengeList />
      </div>
    </aside>
  );
}

/** The left panel's tabs: what can go on the sheet, what is saved, and what to learn from. */
const TABS = [
  ["parts", "Parts"],
  ["projects", "Projects"],
  ["learn", "Learn"],
] as const;
type LibraryTab = (typeof TABS)[number][0];
const useLibrary = create<{ tab: LibraryTab }>(() => ({ tab: "parts" }));
/** Each palette tile's place in the palette, for its arrow keys. */
const tileIndex = new Map(LIBRARY.flatMap(({ parts }) => parts).map(({ name }, i) => [name, i]));

/** Shows a tab of the left panel. Focus inside a panel that goes moves to the tab, not back to the page. */
function showTab(tab: LibraryTab) {
  const leaving = document.activeElement?.closest("[role=tabpanel]");
  useLibrary.setState({ tab });
  requestAnimationFrame(() => {
    document.querySelector(".parts")?.scrollTo({ top: 0 });
    if (leaving) document.querySelector<HTMLElement>(".library-nav [aria-selected=true]")?.focus();
  });
}

/** Opens the Learn tab at a section, with focus on its heading, so Tab carries on there. */
function showLearn(section: "examples" | "challenges") {
  useLibrary.setState({ tab: "learn" });
  requestAnimationFrame(() => {
    const heading = document.querySelector<HTMLElement>(`[data-section="${section}"] h2`);
    heading?.scrollIntoView({ block: "nearest" });
    if (!heading) return;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
  });
}

/** After opening something from the panel: says so, and goes back to the parts to build with. */
function opened(message: string) {
  announce(message);
  showTab("parts");
}

/** Puts a part on the sheet without a pointer: at the left, below everything there, selected for the inspector. */
function placeFromKeyboard(kind: PartKind | "label" | "note", width: number, definition?: string) {
  const editor = useEditor.getState();
  const { components, junctions, notes } = editor.circuit;
  const bottom = Math.max(
    -2,
    ...components.map((c) => c.position.y + layoutOf(c).height),
    ...junctions.map((j) => j.position.y),
    ...notes.map((n) => n.position.y + noteSize(n.text).height),
  );
  const position = { x: 2, y: bottom + 3 };
  if (kind === "label") {
    const id = editor.addLabel(position);
    // Its Name field takes the keyboard, as after a click.
    if (id) useCanvasHints.setState({ focusValue: id });
  } else if (kind === "note") {
    useCanvasHints.setState({ focusValue: editor.addNote(position) });
  } else {
    if (definition) editor.armChip(definition);
    else editor.arm(kind, width);
    const id = useEditor.getState().add(kind, position);
    const { circuit } = useEditor.getState();
    const part = circuit.components.find((c) => c.id === id);
    if (part) announce(`${partName(circuit.components, part)} placed and selected.`);
  }
  viewControls.fit?.();
}

/** The keyboard and gesture reference: from the toolbar, or `?` anywhere outside a field. */
function ShortcutsHelp() {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const id = useId();
  // Focus starts at the title, so a short window opens on the top of the list and not on the button below it.
  const open = () => {
    dialog.current?.showModal();
    title.current?.focus();
  };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || !onCanvas(e.target) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      open();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <>
      <ToolButton
        icon="keyboard"
        label="Keyboard shortcuts"
        tip="Keyboard shortcuts and gestures (?)"
        iconOnly
        className="button-icon tip-end toolbar-help"
        aria-keyshortcuts="Shift+?"
        onClick={open}
      />
      {createPortal(
      <dialog
        ref={dialog}
        className="dialog dialog-wide"
        aria-labelledby={`${id}-title`}
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => e.target === dialog.current && dialog.current.close()}
        // Opened from the More menu, its button is hidden again by now: focus goes back to More instead of the page.
        onClose={() =>
          requestAnimationFrame(() => {
            const more = document.querySelector<HTMLElement>(".toolbar-more");
            if (document.activeElement === document.body && more?.offsetParent) more.focus();
          })
        }
      >
        <h2 ref={title} id={`${id}-title`} className="type-title dialog-title" tabIndex={-1}>
          Shortcuts and gestures
        </h2>
        <dl className="shortcut-list type-body">
          {HELP.map(([keys, action]) => (
            <div key={action}>
              <dt>{keys}</dt>
              <dd>{action}</dd>
            </div>
          ))}
        </dl>
        <div className="dialog-actions">
          <button type="button" className="button type-label" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
      </dialog>,
        document.body,
      )}
    </>
  );
}

const keys = (...names: string[]) =>
  names.map((name, i) => (
    <kbd key={i} className="kbd">
      {name}
    </kbd>
  ));
/** The shortcuts-and-gestures list: what to do, and what it does. */
const HELP: [ReactNode, string][] = [
  ["Drag from a port or junction", "Wire it"],
  ["Drop a wire on a wire", "Branch it"],
  ["Drag a wire", "Reshape it"],
  ["Click a junction, then drag", "Move it"],
  ["Drag empty space", "Select; Shift adds"],
  ["Double-click a chip", "Look inside it while it runs"],
  [keys("R"), "Rotate; Shift turns back"],
  [keys("Del"), "Delete the selection"],
  [<>{keys("Space")} + drag</>, "Pan"],
  ["Wheel", "Zoom"],
  [keys("F"), "Fit the sheet in view"],
  ["Press a push button's cap", "Hold it; its key holds it too, until Esc, Tab or a click elsewhere"],
  [keys(MOD, "C", "X", "V"), "Copy, cut, paste"],
  [keys(MOD, "D", "A"), "Duplicate, select all"],
  [keys(MOD, "Z"), "Undo"],
  [keys(MOD, "Shift", "Z"), "Redo"],
  [<>{keys("Enter")} on a part</>, "Place it on the sheet"],
  [keys("←→↑↓"), "Move in the palette"],
  [keys("F6"), "Next pane; Shift goes back"],
  [keys("."), "Next delta, while Deltas is on"],
  [keys("?"), "This list"],
];

function Canvas() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let disposed = false;
    let dispose: (() => void) | undefined;
    // React may unmount before Pixi finishes its async start-up.
    mountCanvas(element).then(
      ({ stop, bind }) => {
        if (disposed) return stop();
        dispose = stop;
        bind();
      },
      (error: unknown) => (element.textContent = `Canvas failed to start: ${String(error)}`),
    );
    return () => {
      disposed = true;
      dispose?.();
    };
  }, []);
  return (
    <div className="canvas-area">
      <main
        ref={host}
        className="canvas-host"
        aria-label="Circuit canvas"
        tabIndex={0}
        aria-description="Part keys arm a part, F fits the sheet, R turns, Delete removes the selection. Press question mark for all shortcuts."
      />
      <div className="canvas-tools" role="region" aria-label="Canvas tools">
        <EmptyHint />
        <ZoomControls />
      </div>
    </div>
  );
}

/** Pixels per tick, and a lane's height, on the waveform panel (ADR 0026). */
const TICK_PX = 12;
const LANE_HEIGHT = 24;
/** Height of the time axis above the lanes. */
const AXIS_HEIGHT = 20;
/** Cycles between labels on the time axis: 5 cycles are 120 pixels. */
const CYCLE_LABELS = 5;

/**
 * In a trace as the worker sends it, `[t0, v0, u0, t1, v1, u1, …]`, the index of the last change at or before `tick`, or -1
 * when the record starts later. A binary search: a trace holds up to 4,097 changes, read every frame.
 */
function changeAt(trace: Float64Array, tick: number): number {
  let [low, high, found] = [0, trace.length / WAVE_STRIDE - 1, -1];
  while (low <= high) {
    const middle = (low + high) >> 1;
    if ((trace[WAVE_STRIDE * middle] ?? Infinity) <= tick) [found, low] = [middle, middle + 1];
    else high = middle - 1;
  }
  return found;
}

/** What a trace held at `tick`; nothing before its record began. */
function valueAt(trace: Float64Array, tick: number): { value: number; unknown: number } | undefined {
  const i = changeAt(trace, tick);
  return i < 0 ? undefined : { value: trace[WAVE_STRIDE * i + 1] ?? 0, unknown: trace[WAVE_STRIDE * i + 2] ?? 0 };
}

/**
 * A trace's name: its net label, else the part driving it with the port unless that is `out`, else the wire's ID. In a chip
 * it is named as its sheet names it, after the chips it is in; a net driven from around the chip, by the pin it enters
 * through (ADR 0052).
 */
function traceName(state: Sheets, loaded: Loaded, net: number, wire: string): string {
  const { sheet, prefix, id, inside } = located(state, wire);
  return [...chipNames({ ...state, inside }), nameOnSheet(sheet, prefix, loaded, net, id)].join(" › ");
}
function nameOnSheet(circuit: Circuit, prefix: string, loaded: Loaded, net: number, wire: string): string {
  const onNet = circuit.wires.filter((w) => loaded.wireNets[prefix + w.id] === net);
  const label = circuit.junctions.find((j) => j.name && onNet.some((w) => endOwner(w.from) === j.id || endOwner(w.to) === j.id));
  if (label?.name) return label.name;
  const from = cut(prefix, loaded.netDrivers[net] ?? "");
  // Net 0 is shared by every wire that nothing drives, so it names no pin.
  const entry = () => {
    const pins = net === 0 ? [] : circuit.components.filter((c) => c.kind === "switch" && loaded.portNets[prefix + c.id]?.out === net);
    // Several pins may be fed by one net outside: the one this wire comes from.
    const ends = circuit.wires.filter((w) => w.id === wire).flatMap((w) => [endOwner(w.from), endOwner(w.to)]);
    return pins.find((c) => ends.includes(c.id)) ?? pins[0];
  };
  const part = circuit.components.find((c) => c.id === from) ?? entry();
  if (!part) return wire;
  // A component's pins are keyed by their parts' IDs, which may be random: it is named by itself, as before ADR 0033.
  const port = part.kind === "custom" ? undefined : Object.entries(loaded.portNets[prefix + part.id] ?? {}).find(([, n]) => n === net)?.[0];
  const name = partName(circuit.components, part);
  return port && port !== "out" ? `${name} ${port}` : name;
}

/**
 * One lane: a 1-bit trace as a high and low line, a wider one as a band with each value's hex digits where they fit.
 * An X or a Z runs along the middle, dashed in its own colour; a band with unknown digits is outlined so (ADR 0035).
 */
function Lane({ trace, width, start, end }: { trace: Float64Array; width: number; start: number; end: number }) {
  // From the change in force at `start`: keyed by the tick each began, so a band keeps its element as time scrolls.
  const segments: { tick: number; x0: number; x1: number; value: number; unknown: number; cutLeft: boolean; cutRight: boolean }[] = [];
  for (let i = Math.max(0, changeAt(trace, start)); WAVE_STRIDE * i < trace.length; i++) {
    const at = WAVE_STRIDE * i;
    const [tick = 0, value = 0, unknown = 0] = [trace[at], trace[at + 1], trace[at + 2]];
    if (tick > end) break;
    const to = Math.min(trace[at + WAVE_STRIDE] ?? end + 1, end + 1);
    const from = Math.max(tick, start);
    // A value running past the window's edge has no end to draw there.
    const cutRight = (trace[at + WAVE_STRIDE] ?? Infinity) > end;
    if (to > from) segments.push({ tick, x0: (from - start) * TICK_PX, x1: (to - start) * TICK_PX, value, unknown, cutLeft: tick < start, cutRight });
  }
  const [top, bottom, middle] = [4, LANE_HEIGHT - 4, LANE_HEIGHT / 2];
  if (width === 1) {
    // The steps between levels; an unknown stretch leaves a gap in this line and is drawn on its own below.
    const d = segments
      .map(({ x0, x1, value, unknown }, i) => {
        const level = unknown ? middle : value ? top : bottom;
        return `${i && !unknown && !segments[i - 1]?.unknown ? "V" : `M${x0} `}${level}${unknown ? "" : `H${x1}`}`;
      })
      .join("");
    // Amber only where the signal is 1, as on a wire (ADR 0008).
    const high = segments.flatMap(({ x0, x1, value, unknown }) => (value && !unknown ? [`M${x0} ${top}H${x1}`] : [])).join("");
    const along = (x: boolean) => segments.flatMap(({ x0, x1, value, unknown }) => (unknown && Boolean(value) === x ? [`M${x0} ${middle}H${x1}`] : [])).join("");
    return (
      <>
        <path className="wave-bit" d={d} />
        <path className="wave-high" d={high} />
        <path className="wave-x" d={along(true)} />
        <path className="wave-z" d={along(false)} />
      </>
    );
  }
  return segments.map(({ tick, x0, x1, value, unknown, cutLeft, cutRight }) => {
    if (x1 - x0 < 8) return null;
    // Without `0x`, so an 8-bit value fits in one cycle; the value column has it in full.
    const text = hex(value, width, unknown).slice(2);
    return (
      <g key={tick}>
        <polygon
          className={unknown ? "wave-bus wave-unknown" : "wave-bus"}
          points={[
            ...(cutLeft ? [[x0, bottom], [x0, top]] : [[x0 + 2, middle], [x0 + 4, top]]),
            ...(cutRight ? [[x1, top], [x1, bottom]] : [[x1 - 4, top], [x1 - 2, middle], [x1 - 4, bottom]]),
            ...(cutLeft ? [] : [[x0 + 4, bottom]]),
          ]
            .map(([x, y]) => `${x},${y}`)
            .join(" ")}
        />
        {x1 - x0 >= text.length * 7 + 8 && (
          <text className="wave-text" x={(x0 + x1) / 2} y={middle} textAnchor="middle" dominantBaseline="central">
            {text}
          </text>
        )}
      </g>
    );
  });
}

/** The waveform panel, started afresh whenever time goes back (a load or a reset), so no cursor outlives its record. */
function WavePanels() {
  const epoch = useSim((s) => s.epoch);
  // The height a drag set, kept when the panel starts afresh; null lets it fit its rows.
  const [height, setHeight] = useState<number | null>(null);
  return <WavePanel key={epoch} height={height} setHeight={setHeight} />;
}

/** Smallest and largest heights a drag gives the waveform panel, and a key press's step. */
const WAVES_MIN = 72;
const wavesMax = () => Math.round(window.innerHeight * 0.7);
const WAVES_STEP = 24;

/**
 * The watched wires' recorded values over ticks (ADR 0026), drawn from the engine's record alone. A click places a
 * cursor; Left and Right move it a tick, Escape removes it; the value column shows the cursor's tick, or now.
 */
function WavePanel({ height: chosen, setHeight }: { height: number | null; setHeight: (height: number | null) => void }) {
  const watches = useEditor(useShallow(liveWatches));
  const sheets = useEditor(useShallow(({ circuit, definitions }) => ({ circuit, definitions })));
  const watch = useEditor((s) => s.watch);
  const loaded = useSim((s) => s.loaded);
  const waves = useSim((s) => s.waves);
  const stale = useSim((s) => s.stale);
  const running = useSim((s) => s.running);
  const [cursor, setCursor] = useState<number | null>(null);
  const panel = useRef<HTMLElement>(null);
  const drag = useRef<{ y: number; height: number } | null>(null);
  const resize = (to: number) => setHeight(Math.min(Math.max(Math.round(to), WAVES_MIN), wavesMax()));
  const shown = () => panel.current?.getBoundingClientRect().height ?? WAVES_MIN;
  const [lanes, setLanes] = useState<HTMLDivElement | null>(null);
  const [laneWidth, setLaneWidth] = useState(0);
  const help = useId();
  useEffect(() => {
    if (!lanes) return;
    const observer = new ResizeObserver(() => setLaneWidth(lanes.clientWidth));
    observer.observe(lanes);
    return () => observer.disconnect();
  }, [lanes]);
  if (watches.length === 0) return null;

  // One row per net, named by the first wire watched on it; its × stops watching every wire on that net.
  const rows: { wires: string[]; net: number; width: number }[] = [];
  for (const wire of watches) {
    const net = loaded?.wireNets[wire];
    if (net === undefined) continue;
    const row = rows.find((r) => r.net === net);
    if (row) row.wires.push(wire);
    else rows.push({ wires: [wire], net, width: loaded?.wireWidths[wire] ?? 1 });
  }
  const time = waves?.time ?? 0;
  const start = Math.max(0, time + 1 - Math.max(1, Math.floor(laneWidth / TICK_PX)));
  // A cursor scrolled out of the window is gone; a run under way does not drag it along.
  const at = cursor !== null && cursor >= start && cursor <= time ? cursor : null;
  const following = running && at === null;
  const where = at === null ? `now, tick ${time}` : `tick ${at}, cycle ${Math.floor((at + 1) / 2)}`;
  const trace = (net: number) => (stale || !waves ? undefined : waves.traces[waves.nets.indexOf(net)]);
  const height = AXIS_HEIGHT + rows.length * LANE_HEIGHT;
  const tickAt = (e: ReactMouseEvent<HTMLDivElement>) =>
    Math.min(time, start + Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / TICK_PX));
  // Moving the cursor by key says what the signals held there.
  const moveTo = (tick: number) => {
    setCursor(tick);
    const held = rows.map(({ wires, net, width }) => {
      const t = trace(net);
      const held = t && valueAt(t, tick);
      return `${loaded ? traceName(sheets, loaded, net, wires[0] ?? "") : ""} ${held === undefined ? "unknown" : showValue(held.value, width, held.unknown)}`;
    });
    announce(held.join(", "));
  };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (step) moveTo(Math.min(Math.max((at ?? time) + step, start), time));
    else if (e.key === "Home") moveTo(start);
    else if (e.key === "End") moveTo(time);
    else if (e.key === "Escape") setCursor(null);
    else return;
    // Not the canvas's too: Escape there clears the selection.
    e.preventDefault();
    e.stopPropagation();
  };
  // Rising edges every few cycles, labelled with their cycle number.
  const cycles: number[] = [];
  for (let c = Math.max(1, Math.ceil((start + 1) / 2 / CYCLE_LABELS)) * CYCLE_LABELS; 2 * c - 1 <= time; c += CYCLE_LABELS) cycles.push(c);

  return (
    <section ref={panel} className="waves" aria-label="Waveforms" style={chosen === null ? undefined : { height: chosen, maxHeight: "none" }}>
      <div
        className="waves-grip"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize waveforms"
        tabIndex={0}
        aria-valuemin={WAVES_MIN}
        aria-valuemax={wavesMax()}
        aria-valuenow={chosen ?? WAVES_MIN}
        aria-valuetext={chosen === null ? "fits its rows" : `${chosen} pixels tall`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { y: e.clientY, height: shown() };
        }}
        onPointerMove={(e) => drag.current && resize(drag.current.height - (e.clientY - drag.current.y))}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
        onDoubleClick={() => setHeight(null)}
        onKeyDown={(e) => {
          const to = { ArrowUp: shown() + WAVES_STEP, ArrowDown: shown() - WAVES_STEP, Home: WAVES_MIN, End: wavesMax() }[e.key];
          if (to === undefined) return;
          e.preventDefault();
          resize(to);
        }}
      />
      <div className="waves-head">
        <h2 className="type-heading panel-title">Waveforms</h2>
        <p className="waves-time">{at === null ? `Now: tick ${time}, cycle ${Math.floor((time + 1) / 2)}` : `Cursor: tick ${at}, cycle ${Math.floor((at + 1) / 2)}`}</p>
      </div>
      <div className="waves-names">
        {/* Level with the time axis beside it. */}
        <p className="waves-columns" aria-hidden="true">
          <span>Signal</span>
          <span>Value</span>
        </p>
        <p id={help} className="visually-hidden">
          Click a lane to place the cursor. Left and Right move it a tick, Escape removes it.
        </p>
        <ul className="waves-rows">
          {rows.map(({ wires, net, width }) => {
            const name = loaded ? traceName(sheets, loaded, net, wires[0] ?? "") : (wires[0] ?? "");
            const t = trace(net);
            const held = t && valueAt(t, at ?? time);
            return (
              <li key={net} className="waves-row">
                <span className="type-label waves-name">{name}</span>
                <span className="type-value waves-value">{held === undefined ? "unknown" : showValue(held.value, width, held.unknown)}</span>
                <button
                  type="button"
                  className="button button-quiet waves-remove"
                  aria-label={`Stop watching ${name}`}
                  onClick={() => wires.forEach((w) => watch(w, false))}
                >
                  <Icon name="close" size={12} />
                </button>
              </li>
            );
          })}
        </ul>
      </div>
      <div
        ref={setLanes}
        className="waves-lanes"
        tabIndex={0}
        role="slider"
        aria-label="Waveform cursor"
        aria-describedby={help}
        // Still while a run moves time on, or a screen reader would read every tick.
        aria-valuemin={following ? 0 : start}
        aria-valuemax={following ? 0 : time}
        aria-valuenow={following ? 0 : (at ?? time)}
        aria-valuetext={following ? "following the run" : where}
        onKeyDown={onKeyDown}
        onClick={(e) => setCursor(tickAt(e))}
      >
        <svg width={(time + 1 - start) * TICK_PX} height={height} aria-hidden="true">
          {cycles.map((c) => (
            <g key={c}>
              <text className="wave-axis" x={(2 * c - 1 - start) * TICK_PX} y={11} textAnchor="middle">
                {c}
              </text>
              <line className="wave-tick" x1={(2 * c - 1 - start) * TICK_PX} x2={(2 * c - 1 - start) * TICK_PX} y1={14} y2={AXIS_HEIGHT} />
            </g>
          ))}
          {rows.map(({ net, width }, i) => {
            const t = trace(net);
            return (
              <g key={net} transform={`translate(0 ${AXIS_HEIGHT + i * LANE_HEIGHT})`}>
                {t && <Lane trace={t} width={width} start={start} end={time} />}
              </g>
            );
          })}
          {at !== null && <line className="wave-cursor" x1={(at - start + 0.5) * TICK_PX} x2={(at - start + 0.5) * TICK_PX} y1={0} y2={height} />}
        </svg>
      </div>
    </section>
  );
}

/** On an empty sheet with nothing armed: how to start. */
function EmptyHint() {
  const show = useEditor(
    (s) => s.circuit.components.length === 0 && s.circuit.junctions.length === 0 && s.circuit.notes.length === 0 && !s.armed && !s.armedLabel && !s.armedNote,
  );
  if (!show) return null;
  return (
    <div className="canvas-empty">
      <p className="type-body">
        <strong>Empty sheet.</strong> Choose a part, or press <kbd className="kbd">S</kbd> for a switch, then click here to place it.
      </p>
      {/* The whole loop, drawn as one wire. */}
      <ol className="empty-steps type-caption">
        <li>
          <PartGlyph name="AND" />
          Place parts
        </li>
        <li>
          <PartGlyph name="Splitter" />
          Drag to wire
        </li>
        <li>
          <PartGlyph name="Clock" />
          Run it
        </li>
      </ol>
      <div className="canvas-empty-actions">
        <button type="button" className="button type-label" onClick={() => showLearn("examples")}>
          Browse examples
        </button>
        <button type="button" className="button type-label" onClick={() => showLearn("challenges")}>
          Try a challenge
        </button>
      </div>
    </div>
  );
}

function ZoomControls() {
  const zoom = useCanvasHints((s) => s.zoom);
  return (
    <div className="zoom-controls" role="group" aria-label="Zoom">
      <ToolButton icon="minus" label="Zoom out" tip="Zoom out" iconOnly className="button-icon" onClick={() => viewControls.zoomBy?.(1 / 1.25)} />
      <button type="button" className="button button-quiet zoom-level" title="Zoom to 100%" onClick={() => viewControls.zoomBy?.(1 / zoom)}>
        {Math.round(zoom * 100)}%
      </button>
      <ToolButton icon="plus" label="Zoom in" tip="Zoom in" iconOnly className="button-icon" onClick={() => viewControls.zoomBy?.(1.25)} />
      <span className="toolbar-sep" aria-hidden="true" />
      <ToolButton icon="fit" label="Fit" tip="Fit the sheet in view (F)" className="tip-end" aria-keyshortcuts="F" onClick={() => viewControls.fit?.()} />
    </div>
  );
}

/** "16 Nov, 09:30": when a project changed, in the reader's own locale. */
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Projects kept in this browser (ADR 0029): New circuit, and every saved project, newest first, to open or delete.
 * The work in it is saved as it changes; Export keeps a copy anywhere else.
 */
function ProjectsPanel() {
  const { available, reason, projectId, projects } = useProjects();
  return (
    <section className="panel" aria-labelledby="projects-title" data-section="projects">
      <h2 id="projects-title" className="type-heading panel-title">
        Projects
      </h2>
      <button type="button" className="button type-label projects-new" onClick={() => void (mayReplace() && newCircuit().then(() => opened("New circuit started.")))}>
        <Icon name="plus" size={14} />
        New circuit
      </button>
      {available === false ? (
        <p className="type-caption parts-empty" role="alert">
          {`Not saved in this browser: ${reason ?? "storage is not available"}. Export to keep your work.`}
        </p>
      ) : (
        <>
          {projects.length > 0 && (
            <ul className="chip-list">
              {projects.map((p) => (
                <li key={p.id} className="chip-row">
                  <button
                    type="button"
                    className="part-tile type-label project-tile"
                    aria-current={p.id === projectId ? "true" : undefined}
                    title={`Changed ${when(p.modifiedAt)}`}
                    onClick={() => void (p.id !== projectId && openProject(p.id).then(() => opened(`Opened ${p.name}.`)))}
                  >
                    <span className="project-tile-name">{p.name}</span>
                    <span className="type-caption project-tile-when">{when(p.modifiedAt)}</span>
                  </button>
                  <button
                    type="button"
                    className="chip-delete type-label"
                    aria-label={`Delete project ${p.name}`}
                    title={`Delete project ${p.name}`}
                    onClick={() => {
                      if (window.confirm(`Delete the project ${p.name} from this browser? This cannot be undone.`))
                        void deleteProject(p.id).then(() => announce(`Deleted ${p.name}.`));
                    }}
                  >
                    <Icon name="close" size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="type-caption parts-empty">Saved in this browser as you work. Export keeps a copy anywhere else.</p>
        </>
      )}
    </section>
  );
}

/** Opens a challenge's starter (ADR 0025), asking first as Import does, on the sheet of the component to build. */
function ChallengeList() {
  const progress = useProjects((s) => s.progress);
  const start = async ({ name, challenge }: ChallengeEntry) => {
    // Bundled and proved to open by challenges.test.ts.
    const document = starterDocument(name);
    if (!mayReplace()) return;
    if (await openDocument(document)) {
      useEditor.getState().openSheet(challenge.definition);
      opened(`Opened the challenge ${challenge.title}.`);
    }
  };
  return (
    <section className="panel" aria-labelledby="challenges-title" data-section="challenges">
      <h2 id="challenges-title" className="type-heading panel-title">
        Challenges
      </h2>
      <ol className="challenge-list">
        {CHALLENGES.map((entry, i) => (
          <li key={entry.name}>
            {/* Numbered: they are an order to work through, and a chip may share a title. */}
            <button type="button" className="part-tile type-label" onClick={() => void start(entry)}>
              <span className="part-name">
                <span className="challenge-number">{i + 1}.</span> {entry.challenge.title}
              </span>
              {progress[entry.name] && (
                <span className="challenge-done" role="img" aria-label="passed">
                  <Icon name="check" size={14} />
                </span>
              )}
            </button>
          </li>
        ))}
      </ol>
      {Object.keys(progress).length > 0 && (
        <button
          type="button"
          className="button type-label challenge-clear"
          onClick={() => {
            if (window.confirm("Clear your challenge progress in this browser?")) void clearProgress();
          }}
        >
          Clear progress
        </button>
      )}
    </section>
  );
}

/** "A, B and C". */
const list = (items: string[]) => new Intl.ListFormat("en").format(items);

/**
 * Components from another document (ADR 0027): a project file or a bundled example is read, never opened, and the
 * components ticked come into this document with those they contain. The rules for IDs and names are `addDefinitions`.
 */
function AddComponents() {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const id = useId();
  // The source chosen, `example:name` or `library:id`, kept so that arrow keys on the closed list step through them
  // (Windows fires change on each).
  const [example, setExample] = useState("");
  const library = useProjects((s) => s.library);
  const shelf = example.startsWith("library:") ? library.find((e) => `library:${e.id}` === example) : undefined;
  const [source, setSource] = useState<{ title: string; definitions: Definition[]; sets?: InstructionSet[] } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  // Only the latest choice of source is shown, whichever finishes loading first.
  const latest = useRef(0);

  const choose = async (title: string, read: () => Promise<CircuitDocument>) => {
    const me = ++latest.current;
    // The list goes while the next loads, so nothing is ticked in, or added from, the source before it.
    setSource(null);
    setPicked([]);
    setMessage(null);
    try {
      const document = await read();
      if (me !== latest.current) return;
      setSource({ title, definitions: document.definitions, sets: document.instructionSets });
      setPicked([]);
      if (document.definitions.length === 0) setMessage({ text: `${title} has no components.`, error: false });
    } catch (error) {
      if (me !== latest.current) return;
      setSource(null);
      setMessage({ text: error instanceof Error ? error.message : String(error), error: true });
    }
  };
  const readFile = async (file: File) => {
    if (file.size > MAX_DOCUMENT_BYTES) throw new Error(`Could not read ${file.name}: it is too large to be a Clockyard circuit.`);
    const result = parseDocument(await file.text());
    if (!result.ok) throw new Error(`Could not read ${file.name}: ${result.error}`);
    return result.document;
  };
  const add = () => {
    if (!source || picked.length === 0) return;
    const { added, reused, refusal } = useEditor.getState().addComponents(source.definitions, picked, source.sets);
    if (refusal) return setMessage({ text: refusal, error: true });
    const names = (ds: Definition[]) => [...new Set(ds.map((d) => d.name))];
    const text = [
      added.length > 0 && `Added ${list(names(added))}.`,
      reused.length > 0 && `${list(names(reused))} ${names(reused).length === 1 ? "was" : "were"} already here.`,
    ]
      .filter(Boolean)
      .join(" ");
    setMessage({ text, error: false });
    setPicked([]);
    // Add is disabled now that nothing is ticked: focus moves on instead of falling back to the page.
    close.current?.focus();
  };
  // Everything each component brings along, at any depth, so the list says what comes with it.
  const contents = (definition: Definition) =>
    withContents(source?.definitions ?? [], [definition.id])
      .filter((d) => d.id !== definition.id)
      .map((d) => d.name);

  return (
    <>
      <button
        type="button"
        className="button type-label add-components"
        onClick={() => {
          // A fresh choice each time: a library entry saved again since would otherwise be added as it was.
          setExample("");
          setSource(null);
          setPicked([]);
          setMessage(null);
          dialog.current?.showModal();
        }}
      >
        <Icon name="plus" size={14} />
        Add components…
      </button>
      {/* Keys typed here are the dialog's, not part shortcuts. */}
      <dialog ref={dialog} className="dialog" aria-labelledby={`${id}-title`} onKeyDown={(e) => e.stopPropagation()}>
        <h2 id={`${id}-title`} className="type-title dialog-title">
          Add components
        </h2>
        <p className="type-body dialog-text">
          Copy components from another circuit into this one. Pick a bundled example, a component from your library, or a project
          file; it is read, not opened.
        </p>
        <div className="dialog-row">
          <label className="field-label" htmlFor={`${id}-example`}>
            From an example or your library
          </label>
          <span className="select">
          <select
            id={`${id}-example`}
            className="input"
            value={example}
            onChange={(e) => {
              const value = e.target.value;
              setExample(value);
              const entry = EXAMPLES.find((x) => `example:${x.name}` === value);
              const kept = library.find((x) => `library:${x.id}` === value);
              if (entry) void choose(entry.title, () => exampleDocument(entry.name));
              else if (kept) void choose(kept.name, async () => libraryDocument(kept));
            }}
          >
            <option value="">Choose…</option>
            <optgroup label="Examples">
              {EXAMPLES.map(({ name, title }) => (
                <option key={name} value={`example:${name}`}>
                  {title}
                </option>
              ))}
            </optgroup>
            {library.length > 0 && (
              <optgroup label="Your library">
                {library.map((e) => (
                  <option key={e.id} value={`library:${e.id}`}>
                    {e.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          </span>
          <button type="button" className="button type-label" onClick={() => picker.current?.click()}>
            From a file…
          </button>
          <input
            ref={picker}
            type="file"
            accept=".json,application/json"
            hidden
            data-testid="components-file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              setExample("");
              void choose(file.name, () => readFile(file));
            }}
          />
        </div>
        {source && source.definitions.length > 0 && (
          <fieldset className="dialog-choices">
            <legend className="type-label">{`Components in ${source.title}`}</legend>
            {source.definitions.map((d) => {
              const inner = contents(d);
              return (
                <label key={d.id} className="dialog-choice type-body">
                  <input
                    type="checkbox"
                    checked={picked.includes(d.id)}
                    onChange={(e) => setPicked((p) => (e.target.checked ? [...p, d.id] : p.filter((x) => x !== d.id)))}
                  />
                  {d.name}
                  {inner.length > 0 && <span className="type-caption dialog-hint">{` with ${list(inner)}`}</span>}
                </label>
              );
            })}
          </fieldset>
        )}
        <p className={`type-body dialog-text${message?.error ? " field-error" : ""}`} aria-live="polite">
          {message?.text}
        </p>
        <p id={`${id}-add-why`} className="visually-hidden">
          Tick at least one component to add.
        </p>
        <div className="dialog-actions">
          {shelf && (
            <button
              type="button"
              className="button type-label"
              onClick={async () => {
                if (!window.confirm(`Remove ${shelf.name} from your library? Projects that already added it keep their copy.`)) return;
                const failed = await removeFromLibrary(shelf.id);
                if (failed) return setMessage({ text: `Could not remove ${shelf.name} from your library: ${failed}`, error: true });
                setExample("");
                setSource(null);
                setPicked([]);
                setMessage({ text: `${shelf.name} removed from your library.`, error: false });
                // This button goes with the entry: focus moves on instead of falling back to the page.
                close.current?.focus();
              }}
            >
              Remove from library
            </button>
          )}
          <button
            type="button"
            className="button button-primary type-label"
            aria-disabled={picked.length === 0 || undefined}
            aria-describedby={picked.length === 0 ? `${id}-add-why` : undefined}
            onClick={add}
          >
            Add
          </button>
          <button ref={close} type="button" className="button type-label" onClick={() => dialog.current?.close()}>
            Close
          </button>
        </div>
      </dialog>
    </>
  );
}

/** The bundled examples, from a gate to a game (ADR 0027); each opens as Import opens a file, asking before it replaces a circuit. */
function ExampleList() {
  const [problem, setProblem] = useState<string | null>(null);
  // Only the latest click opens: a second click, or another example's file loading sooner, never asks twice.
  const latest = useRef(0);
  const open = async (name: string) => {
    const me = ++latest.current;
    setProblem(null);
    try {
      const document = await exampleDocument(name);
      if (me === latest.current && mayReplace() && (await openDocument(document))) opened(`Opened ${document.metadata.name}.`);
    } catch (error) {
      // Bundled and proved to open by examples.test.ts; what remains is the file failing to load.
      setProblem(`Could not open the example: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  return (
    <section className="panel" aria-labelledby="examples-title" data-section="examples">
      <h2 id="examples-title" className="type-heading panel-title">
        Examples
      </h2>
      <ol className="challenge-list">
        {EXAMPLES.map(({ name, title }) => (
          <li key={name}>
            <button type="button" className="part-tile type-label" onClick={() => void open(name)}>
              <span className="part-name">{title}</span>
            </button>
          </li>
        ))}
      </ol>
      {problem && (
        <p className="type-body field-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

/** The document's notes (ADR 0027): plain text that travels with the file and its link, edited in place, outside undo. */
function NotesPanel() {
  const notes = useEditor((s) => s.metadata.notes ?? "");
  // ADR 0039: the open sheet's notes, each a button that shows it at 100%, the selection left as it is.
  const onSheet = notesInOrder(useEditor((s) => shownCircuit(s).notes));
  const id = useId();
  // Open on a wide window; on a narrow one the canvas needs the height more, until asked.
  const [open, setOpen] = useState(() => !window.matchMedia("(max-width: 900px)").matches);
  return (
    <section className="panel panel-notes" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="type-heading panel-title">
        <button type="button" className="panel-toggle" aria-expanded={open} aria-controls={`${id}-body`} onClick={() => setOpen(!open)}>
          <Icon name="chevron" size={12} />
          Notes
        </button>
      </h2>
      <div id={`${id}-body`} className="inspector-body" hidden={!open}>
        <textarea
          aria-labelledby={`${id}-title`}
          aria-describedby={`${id}-hint`}
          className="input notes"
          rows={8}
          value={notes}
          placeholder="What this circuit does, and what to try."
          onChange={(e) => useEditor.getState().setNotes(e.target.value)}
        />
        <p id={`${id}-hint`} className="field-hint">
          {`Plain text, saved with the file and in links, up to ${MAX_NOTES.toLocaleString("en")} characters. A blank line starts a new paragraph.`}
        </p>
        {onSheet.length > 0 && (
          <>
            <p className="field-label" id={`${id}-sheet`}>
              On this sheet
            </p>
            <ul className="sheet-notes" role="list" aria-labelledby={`${id}-sheet`}>
              {onSheet.map(({ note, title }) => (
                <li key={note.id}>
                  <button
                    type="button"
                    className="button button-quiet type-label"
                    title={title}
                    onClick={() => {
                      if (!viewControls.show) return;
                      viewControls.show(note.position);
                      announce(`Showing ${title}.`);
                    }}
                  >
                    <span>{title}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}

/** The challenge the document was started from: its text and Check (ADR 0025). The engine decides; this shows its report. */
function ChallengePanel() {
  const entry = useEditor((s) => findChallenge(s.metadata.challenge));
  const sheet = useEditor((s) => s.sheet);
  // The check reads the definitions only (the bench ignores the main circuit); a sheet switch keeps their circuits.
  const circuits = useEditor(useShallow((s) => liveDefinitions(s).map((d) => d.circuit)));
  const built = useEditor((s) => (entry ? s.definitions.find((d) => d.id === entry.challenge.definition) : undefined));
  // With the circuits it checked: any edit to them since makes it out of date, and it is no longer shown.
  const [checked, setChecked] = useState<{ report: Report; circuits: Circuit[] } | null>(null);
  const checking = useRef(false);
  const progress = useProjects((s) => s.progress);
  const current = checked?.circuits.length === circuits.length && checked.circuits.every((c, i) => c === circuits[i]) ? checked.report : null;
  if (!entry) return null;
  const { challenge } = entry;
  const run = async () => {
    // Not disabled while it runs, so keyboard focus stays on the button.
    if (checking.current) return;
    checking.current = true;
    // Cleared first, so the same report checked again is shown and announced again.
    setChecked(null);
    const state = useEditor.getState();
    const definitions = liveDefinitions(state);
    let report: Report;
    try {
      report = await check(project(mainCircuit(state), definitions), challenge, benchOf(challenge));
    } catch (error) {
      // A bench that does not open is the bundle's fault; the button must still work afterwards.
      report = { result: "refused", reason: `Could not check: ${error instanceof Error ? error.message : String(error)}` };
    }
    checking.current = false;
    if (report.result === "passed") void recordPass(entry.name);
    setChecked({ report, circuits: definitions.map((d) => d.circuit) });
  };
  return (
    <section className="panel" aria-labelledby="challenge-title">
      <h2 id="challenge-title" className="type-heading panel-title">
        Challenge
      </h2>
      <div className="inspector-body">
        <p className="type-label inspector-kind">{challenge.title}</p>
        {/* Blank lines part a challenge's text into paragraphs; a single newline breaks a line (ADR 0040). */}
        {challenge.text.split("\n\n").map((part, i) => (
          <p key={i} className="type-body challenge-text">
            {part}
          </p>
        ))}
        {progress[entry.name] && <p className="type-caption challenge-text">{`First passed ${when(progress[entry.name] ?? "")}.`}</p>}
        {built && sheet !== built.id && (
          <button type="button" className="button type-label" onClick={() => useEditor.getState().openSheet(built.id)}>
            Open {built.name}
          </button>
        )}
        {/* The panel's one action until the challenge is passed. */}
        <button type="button" className={`button type-label${progress[entry.name] ? "" : " button-primary"}`} onClick={() => void run()}>
          Check
        </button>
        {/* Announced, but not a second status region next to the status bar's. */}
        <p className={`type-body challenge-result${current?.result === "passed" ? " challenge-passed" : ""}`} aria-live="polite">
          {current && reportText(current, challenge)}
        </p>
      </div>
    </section>
  );
}

function Inspector() {
  const selection = useEditor((s) => s.selection);
  const part = useEditor((s) => (s.selection.length === 1 ? shownCircuit(s).components.find((c) => c.id === s.selection[0]) : undefined));
  const wire = useEditor((s) => (s.selection.length === 1 ? shownCircuit(s).wires.find((w) => w.id === s.selection[0]) : undefined));
  const note = useEditor((s) => (s.selection.length === 1 ? shownCircuit(s).notes.find((n) => n.id === s.selection[0]) : undefined));
  const junction = useEditor((s) =>
    s.selection.length === 1 ? shownCircuit(s).junctions.find((j) => j.id === s.selection[0]) : undefined,
  );
  const resetRoute = useEditor((s) => s.resetRoute);
  const looking = useEditor(isLooking);
  const prefix = useEditor(shownPrefix);
  return (
    <aside className="inspector" aria-label="Inspector">
      <section className="panel">
        <h2 className="type-heading panel-title">Properties</h2>
        {looking && <p className="field-hint inspector-note">{LOOKING}</p>}
        {part ? (
          <>
            {/* Remounts for another part; each field remounts itself when its own value changes. */}
            <PartProperties key={part.id} part={part} />
            {/* A switch or LED alone would be a pin with nothing to wrap (ADR 0040). */}
            {!looking && part.kind !== "switch" && part.kind !== "led" && <MakeComponent key={`make:${part.id}`} count={1} />}
          </>
        ) : wire ? (
          <div className="inspector-body">
            <p className="type-label inspector-kind">Wire</p>
            <p className="type-body inspector-empty">
              {wire.bends ? "Route shaped by hand." : looking ? "Routed automatically." : "Routed automatically. Drag a segment to reshape it."}
            </p>
            {!looking && wire.bends && (
              <button type="button" className="button type-label" onClick={() => resetRoute(wire.id)}>
                Reset route
              </button>
            )}
            <WatchToggle wire={prefix + wire.id} />
          </div>
        ) : junction ? (
          <fieldset className="look-only" disabled={looking}>
            <JunctionProperties key={junction.id} junction={junction} />
          </fieldset>
        ) : note ? (
          // Keyed by its text too: an undo or redo shows the text it brings back, never a stale one to commit again.
          <fieldset className="look-only" disabled={looking}>
            <NoteProperties key={`${note.id}:${note.text}`} note={note} />
          </fieldset>
        ) : selection.length > 1 ? (
          !looking && <MakeComponent count={selection.length} />
        ) : looking ? null : (
          <div className="inspector-body">
            <p className="type-body inspector-empty">Select a component to edit its properties.</p>
            <dl className="field-hint inspector-keys">
              <div>
                <dt>{keys("R")}</dt>
                <dd>Turn it</dd>
              </div>
              <div>
                <dt>{keys("Del")}</dt>
                <dd>Delete it</dd>
              </div>
              <div>
                <dt>{keys("?")}</dt>
                <dd>Every shortcut</dd>
              </div>
            </dl>
          </div>
        )}
      </section>
      <ChallengePanel />
      <NotesPanel />
    </aside>
  );
}

/** Shows a wire's net in the waveform panel, or stops (ADR 0026). */
function WatchToggle({ wire }: { wire: string }) {
  const watching = useEditor((s) => s.watches.includes(wire));
  const full = useEditor((s) => liveWatches(s).length >= MAX_WATCHES);
  const watch = useEditor((s) => s.watch);
  return (
    <>
      <button type="button" className="button type-label" disabled={!watching && full} onClick={() => watch(wire, !watching)}>
        {watching ? "Stop watching" : "Watch"}
      </button>
      {!watching && full && <p className="type-body inspector-empty">{`At most ${MAX_WATCHES} wires can be watched.`}</p>}
    </>
  );
}

/**
 * A note's text (ADR 0038): lines as written, committed when the field is left or on Ctrl+Enter; Escape puts the old
 * text back. Left empty, the note goes, and a new one leaves no undo step.
 */
function NoteProperties({ note }: { note: SheetNote }) {
  const id = useId();
  const focus = useCanvasHints((s) => s.focusValue === note.id);
  const field = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(note.text);
  const cancelled = useRef(false);
  useEffect(() => {
    if (!focus) return;
    field.current?.focus();
    useCanvasHints.setState({ focusValue: null });
  }, [focus]);
  return (
    <div className="inspector-body">
      <p className="type-label inspector-kind">Text</p>
      <div className="field">
        <label className="field-label" htmlFor={id}>
          Text
        </label>
        <textarea
          ref={field}
          id={id}
          className="input"
          rows={4}
          maxLength={MAX_NOTE}
          value={value}
          aria-describedby={`${id}-hint`}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) e.currentTarget.blur();
            else if (e.key === "Escape") {
              cancelled.current = true;
              setValue(note.text);
              e.currentTarget.blur();
            }
          }}
          onBlur={() => {
            const text = cancelled.current ? note.text : value;
            cancelled.current = false;
            useEditor.getState().setNoteText(note.id, text);
          }}
        />
        <p id={`${id}-hint`} className="field-hint">
          {`Shown on the sheet as written, at most ${MAX_NOTE} characters. Ctrl+Enter or leaving the field keeps it, Esc puts it back; empty removes it.`}
        </p>
      </div>
    </div>
  );
}

/** A junction's name makes it a net label (ADR 0015); a new label's Name field takes focus. */
function JunctionProperties({ junction }: { junction: Junction }) {
  const focus = useCanvasHints((s) => s.focusValue === junction.id);
  return (
    <div className="inspector-body">
      <p className="type-label inspector-kind">{junction.name ? "Label" : "Junction"}</p>
      <CommitField
        key={`name:${junction.name ?? ""}`}
        label="Name"
        saved={junction.name ?? ""}
        hint="Junctions with the same name on this sheet are one net."
        focus={focus}
        // One undoable edit; clearing the name of a junction with no wires removes it.
        onCommit={(value) => useEditor.getState().setName(junction.id, value)}
      />
    </div>
  );
}

/** For a selection: turn it into a reusable component (ADR 0012). */
function MakeComponent({ count }: { count: number }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  return (
    <div className="inspector-body">
      <p className="type-body inspector-empty">{count === 1 ? "1 part selected." : `${count} items selected.`}</p>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-name`}>
          Name of the new component
        </label>
        <input
          id={`${id}-name`}
          aria-describedby={`${id}-hint`}
          className="input"
          value={name}
          maxLength={MAX_LABEL}
          spellCheck={false}
          placeholder="Full adder"
          onChange={(e) => setName(e.target.value)}
        />
        <p id={`${id}-hint`} className={`field-hint${error ? " field-error" : ""}`} role={error ? "alert" : undefined}>
          {error ?? "Its switches become inputs and its LEDs outputs, named by their labels. Wires crossing its edge become new pins."}
        </p>
      </div>
      <button
        type="button"
        className="button type-label"
        onClick={() => {
          // Wires crossing the selection become pins from the engine's nets (ADR 0016); no netlist while errors stand.
          const { stale, loaded } = useSim.getState();
          setError(useEditor.getState().makeComponent(name, { stale, nets: loaded && loaded.netCount > 0 ? loaded : null }));
        }}
      >
        Make component
      </button>
    </div>
  );
}

/** Where the editor is: the main circuit, or a definition open on its own sheet, with the way back. */
function Breadcrumb() {
  const sheet = useEditor((s) => s.sheet);
  const closeSheet = useEditor((s) => s.closeSheet);
  const name = useEditor((s) => s.definitions.find((d) => d.id === s.sheet)?.name);
  // The chips looked into (ADR 0052), each named as on the sheet that holds it.
  const chips = useEditor(useShallow(chipNames));
  if (!sheet && chips.length === 0) return null;
  const back = (depth: number) => {
    lookOut(depth);
    focusCanvas();
  };
  // Every level but the shown one is a way back to it.
  const levels = [name ?? "Main circuit", ...chips];
  const shown = levels.pop();
  return (
    <nav className="breadcrumb type-label" aria-label="Sheet">
      <span className="toolbar-sep" aria-hidden="true" />
      {sheet && <ToolButton icon="back" label="Main circuit" tip="Back to the main circuit" iconOnly className="button-icon" onClick={closeSheet} />}
      {levels.map((level, depth) => (
        <Fragment key={depth}>
          <button type="button" className="button button-quiet breadcrumb-level" title={`Back to ${level}`} onClick={() => back(depth)}>
            {level}
          </button>
          <span aria-hidden="true">›</span>
        </Fragment>
      ))}
      <span className="breadcrumb-current" aria-current="page" title={shown}>
        {shown}
      </span>
      {chips.length > 0 ? (
        <span className="breadcrumb-mode" title="This chip as it runs in the circuit. It can be looked at, not changed.">
          Live
        </span>
      ) : (
        <span className="breadcrumb-mode" title="This component alone, from cycle 0. Changes apply everywhere it is used.">
          On its own
        </span>
      )}
    </nav>
  );
}

/** Whether the shown sheet is the inside of a chip (ADR 0052), which can only be looked at. */
const isLooking = (s: EditorState) => s.inside.length > 0;
type Sheets = Pick<EditorState, "circuit" | "definitions">;
/** The names of the chips looked into, outermost first, each as the readout names it on the sheet that holds it. */
const chipNames = (s: Sheets & Pick<EditorState, "inside">) =>
  s.inside.map((id, depth) => {
    const { components } = shownCircuit({ ...s, inside: s.inside.slice(0, depth) });
    const chip = components.find((c) => c.id === id);
    return chip ? partName(components, chip) : id;
  });
/** A part or a label named with the chips it is in, by its full path (ADR 0052); a wire, by its chips alone. */
function pathName(state: Sheets, path: string): string {
  const { sheet, id, inside } = located(state, path);
  const part = sheet.components.find((c) => c.id === id);
  const label = sheet.junctions.find((j) => j.id === id)?.name;
  return [...chipNames({ ...state, inside }), ...(part ? [partName(sheet.components, part)] : label ? [`label ${label}`] : [])].join(" › ");
}
/** Names listed for a problem elsewhere, at most: a loop may hold thousands, each looked up on its sheet. */
const NAMED_ELSEWHERE = 10;
/** What the engine calls a part of the shown sheet: its ID, after the path of the chip looked into. */
const usePath = (id: string) => useEditor((s) => shownPrefix(s) + id);

const PIN_HINT: Partial<Record<PartKind, string>> = {
  switch: "Names this input pin of the circuit.",
  led: "Names this output pin of the circuit.",
};

/**
 * A text field committed on blur (Enter blurs) and cancelled by Escape: the design system's Field rule.
 * Its parent remounts it (by `key`) when the stored value changes.
 */
function CommitField({
  label,
  saved,
  hint,
  onCommit,
  problem,
  maxLength = MAX_LABEL,
  inputMode,
  focus = false,
}: {
  label: string;
  saved: string;
  hint: string;
  onCommit: (value: string) => void;
  /** What is wrong with a value, if anything: it is not committed, and the field says why. */
  problem?: (value: string) => string | null;
  maxLength?: number;
  inputMode?: "numeric";
  /** Takes the keyboard once, when the canvas hands it over (a just-placed label). */
  focus?: boolean;
}) {
  const [draft, setDraft] = useState(saved);
  const [wrong, setWrong] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!focus) return;
    input.current?.focus();
    input.current?.select();
    useCanvasHints.setState({ focusValue: null });
  }, [focus]);
  return (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-input`}>
        {label}
      </label>
      <input
        ref={input}
        id={`${id}-input`}
        aria-describedby={`${id}-hint`}
        aria-invalid={wrong !== null}
        className="input"
        value={draft}
        maxLength={maxLength}
        inputMode={inputMode}
        spellCheck={false}
        onChange={(e) => {
          setDraft(e.target.value);
          setWrong(null);
        }}
        onBlur={() => {
          const bad = problem?.(draft) ?? null;
          // A refused value stays in the field with its reason, until it is corrected or Escape puts the old one back.
          setWrong(bad);
          if (bad) return;
          onCommit(draft);
          // Show what was stored: when normalizing leaves the value unchanged, nothing remounts the field.
          setDraft(saved);
        }}
        onKeyDown={(e) => {
          // Enter and Escape during IME composition pick or dismiss a candidate; they are not ours.
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            const bad = problem?.(draft) ?? null;
            setWrong(bad);
            if (!bad) focusCanvas();
          } else if (e.key === "Escape") {
            // First the old value back, staying here; a second Escape hands the keyboard to the canvas.
            if (draft !== saved || wrong) {
              setDraft(saved);
              setWrong(null);
            } else focusCanvas();
          }
        }}
      />
      <p id={`${id}-hint`} className={`field-hint${wrong ? " field-error" : ""}`} role={wrong ? "alert" : undefined}>
        {wrong ?? hint}
      </p>
    </div>
  );
}

function PartProperties({ part }: { part: CircuitComponent }) {
  const name = useEditor((s) => s.definitions.find((d) => d.id === part.definition)?.name);
  const looking = useEditor(isLooking);
  const closed = useSim((s) => whyNotInside(s.loaded));
  const id = useId();
  return (
    <div className="inspector-body">
      <fieldset className="look-only" disabled={looking}>
      <p className="type-label inspector-kind">
        <PartGlyph name={part.kind === "custom" ? undefined : kindName(part)} />
        {kindName(part)}
      </p>
      <CommitField
        key={`label:${part.props.label ?? ""}`}
        label="Label"
        saved={part.props.label ?? ""}
        hint={PIN_HINT[part.kind] ?? "Shown under the part on the canvas."}
        // One undoable edit.
        onCommit={(value) => useEditor.getState().setLabel(part.id, value)}
      />
      {isFielded(part.kind) && (
        <CommitField
          key={`fields:${part.props.fields?.join()}`}
          label="Fields"
          saved={(part.props.fields ?? []).join(", ")}
          hint={fieldsHint(part.props.fields ?? [])}
          // One undoable edit; it also removes wires to fields that go. Invalid lists change nothing.
          // Room for 32 one-bit fields written "1, 1, …".
          maxLength={4 * MAX_WIDTH}
          problem={(value) => {
            const tokens = value.split(/[\s,]+/).filter(Boolean);
            const why = tokens.every((t) => /^\d+$/.test(t)) ? fieldsProblem(tokens.map(Number)) : "Use whole numbers separated by commas.";
            return why && (why.endsWith(".") ? why : `Fields ${why}.`);
          }}
          onCommit={(value) => {
            // Digits only, as in Width: no 0x4, 1e1 or 4.0.
            const tokens = value.split(/[\s,]+/).filter(Boolean);
            const fields = tokens.every((t) => /^\d+$/.test(t)) ? tokens.map(Number) : [];
            if (!fieldsProblem(fields)) useEditor.getState().setFields(part.id, fields);
          }}
        />
      )}
      {takesWidth(part.kind) && (
        <CommitField
          key={`width:${part.props.width ?? 1}`}
          label="Width"
          saved={String(part.props.width ?? 1)}
          hint={`Bits on every port, 1 to ${MAX_WIDTH}.`}
          problem={wholeNumber(MAX_WIDTH)}
          inputMode="numeric"
          // One undoable edit; anything but a whole number in range leaves the width as it was.
          onCommit={(value) => /^\s*\d+\s*$/.test(value) && useEditor.getState().setWidth(part.id, Number(value))}
        />
      )}
      {takesInputs(part.kind) && (
        <CommitField
          key={`inputs:${part.props.inputCount ?? DEFAULT_INPUTS}`}
          label="Inputs"
          saved={String(part.props.inputCount ?? DEFAULT_INPUTS)}
          hint={`${DEFAULT_INPUTS} to ${MAX_INPUTS}. Fewer deletes the wires to the inputs that go.`}
          problem={(value) =>
            /^\s*\d+\s*$/.test(value) && Number(value) >= DEFAULT_INPUTS && Number(value) <= MAX_INPUTS
              ? null
              : `Enter a whole number from ${DEFAULT_INPUTS} to ${MAX_INPUTS}.`
          }
          inputMode="numeric"
          // One undoable edit (ADR 0038); the gate grows from its top edge and keeps its inputs in place.
          onCommit={(value) => /^\s*\d+\s*$/.test(value) && useEditor.getState().setInputCount(part.id, Number(value))}
        />
      )}
      {looking && part.kind === "switch" && <p className="field-hint">An input pin: its value comes from the sheet around the chip.</p>}
      {!looking && part.kind === "switch" && (part.props.width ?? 1) > 1 && <ValueField part={part} />}
      {isMemory(part.kind) && (
        <CommitField
          key={`address:${part.props.addressWidth ?? DEFAULT_ADDRESS}`}
          label="Address bits"
          saved={String(part.props.addressWidth ?? DEFAULT_ADDRESS)}
          hint={`${2 ** (part.props.addressWidth ?? DEFAULT_ADDRESS)} words; 1 to ${MAX_ADDRESS} address bits.`}
          problem={wholeNumber(MAX_ADDRESS)}
          inputMode="numeric"
          // One undoable edit; a ROM keeps the words that still fit.
          onCommit={(value) => /^\s*\d+\s*$/.test(value) && useEditor.getState().setAddressWidth(part.id, Number(value))}
        />
      )}
      {part.kind === "screen" && <ColumnsField part={part} />}
      {part.kind === "custom" && <InnerButtons definition={part.definition} />}
      {part.kind === "rom" && <RomContents key={`${part.props.width ?? 1}:${(part.props.data ?? []).join()}`} part={part} />}
      {part.kind === "rom" && <RomProgram key={`program:${part.id}`} part={part} />}
      </fieldset>
      {part.kind === "button" && <ButtonFields key={part.id} part={part} />}
      {(part.kind === "ram" || part.kind === "screen") && <RamDump key={`contents:${part.props.addressWidth ?? DEFAULT_ADDRESS}`} part={part} />}
      {part.definition && name !== undefined && (
        <CommitField
          key={name}
          label="Component name"
          saved={name}
          hint="Renames the component everywhere it is used."
          onCommit={(value) => part.definition && useEditor.getState().renameDefinition(part.definition, value)}
        />
      )}
      {part.kind === "custom" && part.definition && (
        <>
          <button
            type="button"
            className="button type-label"
            aria-disabled={closed !== null || undefined}
            aria-describedby={`${id}-look`}
            onClick={() => {
              lookInside(part.id);
              if (closed === null) focusCanvas();
            }}
          >
            Look inside
          </button>
          <p id={`${id}-look`} className="field-hint">
            {closed ?? "Shows it as it runs here, to look at."}
          </p>
          <button
            type="button"
            className="button type-label"
            aria-describedby={`${id}-edit`}
            onClick={() => part.definition && useEditor.getState().openSheet(part.definition)}
          >
            Edit component
          </button>
          <p id={`${id}-edit`} className="field-hint">
            Opens it on its own sheet, to change it everywhere. The run starts again.
          </p>
        </>
      )}
    </div>
  );
}

/** A whole number from 1 to `max`, as a field's `problem` check. */
const wholeNumber = (max: number) => (value: string) =>
  /^\s*\d+\s*$/.test(value) && Number(value) >= 1 && Number(value) <= max ? null : `Enter a whole number from 1 to ${max}.`;

/** Words as the inspector shows them: hex, eight to a line, with X and Z digits where `unknown` has bits (ADR 0035). */
const wordLines = (words: readonly number[], width: number, unknown?: ArrayLike<number>) =>
  Array.from({ length: Math.ceil(words.length / 8) }, (_, row) =>
    words
      .slice(8 * row, 8 * row + 8)
      .map((w, i) => hex(w, width, unknown?.[8 * row + i] ?? 0))
      .join(" "),
  ).join("\n");

/**
 * A ROM's words (ADR 0018): typed in hex, decimal or binary as a wide switch's value, separated by spaces or
 * new lines, from address 0. Applied as one edit when the box loses focus; anything that does not parse or fit
 * changes nothing and says why.
 */
function RomContents({ part }: { part: CircuitComponent }) {
  const width = part.props.width ?? 1;
  const address = part.props.addressWidth ?? DEFAULT_ADDRESS;
  const saved = wordLines(part.props.data ?? [], width);
  const [draft, setDraft] = useState(saved);
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const apply = () => {
    const tokens = draft.split(/[\s,]+/).filter(Boolean);
    const words = tokens.map((t) => parseValue(t, width));
    const bad = tokens.find((_, i) => words[i] === null);
    if (bad !== undefined) return setProblem(`${bad} is not a value from 0 to ${maxValue(width)}.`);
    if (words.length > 2 ** address) return setProblem(`${words.length} words do not fit in ${2 ** address} addresses.`);
    setProblem(null);
    useEditor.getState().setData(part.id, words as number[]);
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-contents`}>
        Contents
      </label>
      <textarea
        id={`${id}-contents`}
        aria-describedby={`${id}-hint`}
        aria-invalid={problem !== null}
        className="input memory-words memory-words-wrap"
        rows={6}
        spellCheck={false}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={apply}
      />
      <p id={`${id}-hint`} className={`field-hint${problem ? " field-error" : ""}`} role={problem ? "alert" : undefined}>
        {problem ?? `Words from address 0, in hex (0x…), decimal or binary (0b…), separated by spaces or commas. Missing words read 0.`}
      </p>
    </div>
  );
}

/** The built-in instruction sets a ROM's program can be in (ADRs 0045, 0049), by the name the editor shows. */
const ISA_NAMES: Record<"" | Isa, string> = { "": "Reference CPU 1 and 2", cpu3: "Reference CPU 3", cpu4: "Reference CPU 4" };
const ISAS = Object.keys(ISA_NAMES) as (keyof typeof ISA_NAMES)[];
/** The width of the ROMs they are for. */
const ISA_WIDTH = 16;
/** Where each set is specified. */
const ISA_PAGES: Record<keyof typeof ISA_NAMES, string> = {
  "": "Reference-CPU assembly (docs/reference-cpu.md, docs/reference-cpu-2.md)",
  cpu3: "Reference CPU 3 assembly (docs/reference-cpu-3.md)",
  cpu4: "Reference CPU 4 assembly (docs/reference-cpu-4.md)",
};

/** The built-in sets other than `isa` that `source` assembles in, with the words it makes there; never the user's (ADR 0053). */
async function assembleElsewhere(source: string, isa: Isa | Table | undefined, width: number, room: number) {
  const others = width === ISA_WIDTH ? ISAS.filter((set) => set !== (isa ?? "")) : [];
  const results = await Promise.all(others.map((set) => assemble(source, set || undefined, room)));
  return others.flatMap((set, i) => {
    const result = results[i];
    return result && result.errors.length === 0 ? [{ set, words: result.words.join() }] : [];
  });
}

/** Names the sets a source assembles in: usually one, but Reference CPUs 3 and 4 share most of their language. */
const elsewhereNote = (sets: (keyof typeof ISA_NAMES)[]) =>
  `This is ${sets.map((set) => ISA_NAMES[set]).join(" or ")} assembly: choose ${sets.length > 1 ? "one of those instruction sets" : "that instruction set"}.`;

/**
 * A ROM's instruction set (ADRs 0045, 0053): the built-in ones for a 16-bit ROM, none for another, and the project's own
 * of the ROM's width. The one it has is always listed, also when a width was changed since; then nothing is assembled or
 * listed with it. Below, the program, for a ROM that has a set.
 */
function RomProgram({ part }: { part: CircuitComponent }) {
  const { isa, width = 1 } = part.props;
  const sets = useEditor((s) => s.instructionSets);
  const looking = useEditor(isLooking);
  const id = useId();
  // Kept here, so a program being typed outlives a width or a set that hides its box for a while.
  const saved = part.props.source ?? "";
  const [draft, setDraft] = useState(saved);
  // Undo, redo or an import that changes the kept source shows that source, not what was typed before
  // (state adjusted while rendering, as React recommends over an effect).
  const [shown, setShown] = useState(saved);
  if (shown !== saved) {
    setShown(saved);
    setDraft(saved);
  }
  const names = setNames(sets);
  const own = sets.find((s) => setRef(s.id) === isa);
  const builtIn = isSetRef(isa) ? undefined : isa;
  const setWidth = own?.width ?? (builtIn || width === ISA_WIDTH ? ISA_WIDTH : null);
  const name = own ? (names.get(own.id) ?? own.name) : ISA_NAMES[builtIn ?? ""];
  const options = [
    ...(width === ISA_WIDTH ? ISAS.map((value) => [value, ISA_NAMES[value]] as const) : [["", "None"] as const]),
    ...(builtIn && width !== ISA_WIDTH ? [[builtIn, `${ISA_NAMES[builtIn]} (${ISA_WIDTH}-bit)`] as const] : []),
    ...sets.filter((s) => s.width === width || s === own).map((s) => [setRef(s.id), `${names.get(s.id) ?? s.name}${s.width === width ? "" : ` (${s.width}-bit)`}`] as const),
  ];
  return (
    <>
      <div className="field">
        <label className="field-label" htmlFor={`${id}-isa`}>
          Instruction set
        </label>
        <span className="select">
          <select id={`${id}-isa`} className="input" value={isa ?? ""} onChange={(e) => useEditor.getState().setIsa(part.id, (e.target.value || null) as Isa | SetRef | null)}>
            {options.map(([value, text]) => (
              <option key={value} value={value}>
                {text}
              </option>
            ))}
          </select>
        </span>
        {setWidth !== null && setWidth !== width && (
          <p className="field-hint field-error" role="status">
            {`${name} is for ${setWidth}-bit ROMs, and this one is ${width} bit${width === 1 ? "" : "s"} wide: its program is kept, but neither assembled nor listed.`}
          </p>
        )}
        {!looking && <InstructionSets part={part.id} width={width} />}
      </div>
      {setWidth === width && <ProgramEditor part={part} language={own ?? builtIn} own={own ? name : null} draft={draft} setDraft={setDraft} />}
    </>
  );
}

/**
 * A ROM's program as assembly in `language` (ADR 0019), `own` naming it if it is the user's: the store's object, another
 * one once it is saved again, so what was answered for the old table is not shown for the new. Assemble writes the words
 * and keeps the source, as one undoable edit, which reloads and resets the circuit. Errors are listed by line and change
 * nothing. Below, the ROM's words as assembly, and a note when they are no longer what the kept source assembles to.
 */
function ProgramEditor({ part, language, own, draft, setDraft }: {
  part: CircuitComponent;
  language: Isa | InstructionSet | undefined;
  own: string | null;
  draft: string;
  setDraft: (draft: string) => void;
}) {
  const saved = part.props.source ?? "";
  const data = part.props.data;
  const address = part.props.addressWidth ?? DEFAULT_ADDRESS;
  const width = part.props.width ?? 1;
  const room = 2 ** address;
  const [errors, setErrors] = useState<AsmError[]>([]);
  /** The last Assemble's result, shown while the ROM still holds the words, source and set it wrote. */
  const [status, setStatus] = useState<{ text: string; words: string; source: string; language?: Isa | Table } | null>(null);
  /** What is wrong with the table of a set of the user's (ADR 0053): one from someone else's file may be faulty. */
  const [faults, setFaults] = useState<AsmError[]>([]);
  /** The listing; null while it is on its way, "unavailable" when the engine cannot answer. */
  const [listing, setListing] = useState<string[] | null | "unavailable">(null);
  /**
   * Whether the words are what the kept source assembles to in the ROM's set: "other" when they are what it assembles
   * to in `sets`; "broken" when it does not assemble, "elsewhere" when it assembles only in `sets`.
   */
  const [check, setCheck] = useState<{ is: "ok" | "edited" | "broken" | "other" | "elsewhere"; sets: (keyof typeof ISA_NAMES)[] }>({ is: "ok", sets: [] });
  const id = useId();
  // Errors in what was typed before the kept source changed go with it.
  const [shown, setShown] = useState(saved);
  if (shown !== saved) {
    setShown(saved);
    setErrors([]);
  }
  // Errors from assembling in another set, or in this one before it was changed, say nothing about it now (ADRs 0045, 0053).
  const [shownLanguage, setShownLanguage] = useState(language);
  if (shownLanguage !== language) {
    setShownLanguage(language);
    setErrors([]);
    setFaults([]);
    setListing(null);
  }
  // The listing and the source check follow the ROM's words, whatever changed them.
  useEffect(() => {
    let current = true;
    const words = data ?? [];
    void disassemble(words.slice(0, DUMP_WORDS), language).then((lines) => current && setListing(lines ?? "unavailable"));
    void (async () => {
      const wrong = typeof language === "object" ? (await checkTable(language)).errors : [];
      if (!current) return;
      setFaults(wrong);
      if (wrong.length > 0) return;
      const result = await assemble(saved, language, room);
      const matches = result.errors.length === 0 && result.words.join() === words.join();
      // Only when it does not match: what the source is in the other sets says why.
      const others = saved === "" || matches ? [] : await assembleElsewhere(saved, language, width, room);
      if (!current) return;
      const broken = result.errors.length > 0;
      const sets = (broken ? others : others.filter((o) => o.words === words.join())).map((o) => o.set);
      setCheck({ is: saved === "" || matches ? "ok" : broken ? (sets.length > 0 ? "elsewhere" : "broken") : sets.length > 0 ? "other" : "edited", sets });
    })();
    return () => {
      current = false;
    };
  }, [data, saved, language, width, room]);
  const run = async () => {
    // Cleared first, so the same errors twice are announced twice.
    setErrors([]);
    setStatus(null);
    const { opens } = useEditor.getState();
    const result = await assemble(draft, language, room);
    // A program in another set says so, after its errors in this one (ADR 0045).
    const elsewhere = result.errors.length > 0 ? (await assembleElsewhere(draft, language, width, room)).map((o) => o.set) : [];
    // The sheet, the project, the ROM's set or width, or the set itself changed while the worker answered: this result is
    // for the old one.
    const now = useEditor.getState();
    const props = now.circuit.components.find((c) => c.id === part.id)?.props;
    if (now.opens !== opens || !props || props.isa !== part.props.isa || (props.width ?? 1) !== width) return;
    if (typeof language === "object" && !now.instructionSets.includes(language)) return;
    const problems =
      result.errors.length > 0
        ? [...result.errors, ...(elsewhere.length > 0 ? [{ line: 0, message: elsewhereNote(elsewhere) }] : [])]
        : result.words.length > room
          ? [{ line: 0, message: `${result.words.length} words do not fit in ${room} addresses: give the ROM more address bits.` }]
          : [];
    setErrors(problems);
    if (problems.length > 0) return;
    useEditor.getState().setData(part.id, result.words, draft);
    // The editor cannot know which CPU a ROM feeds, so it says when a program needs the second (ADR 0036): the first
    // would run those words as NOP, with nothing to show why.
    const second =
      result.second > 0
        ? `; ${result.second} ${result.second === 1 ? "is an instruction" : "are instructions"} only Reference CPU 2 runs`
        : "";
    setStatus({ text: `Assembled ${result.words.length} ${result.words.length === 1 ? "word" : "words"}${second}.`, words: result.words.join(), source: draft, language });
  };
  const note =
    (status && status.source === saved && status.language === language && status.words === (data ?? []).join() && status.text) ||
    (check.is === "edited"
      ? `The words no longer match this source: they were edited directly${own === null ? "" : ", or the instruction set was changed"}. Assemble to write them again.`
      : check.is === "other"
        ? `These words were assembled for ${check.sets.map((set) => ISA_NAMES[set]).join(" or ")}: Assemble to write them for this instruction set.`
        : check.is === "elsewhere"
          ? elsewhereNote(check.sets)
          : check.is === "broken"
            ? "This source no longer assembles; the words are as they were. Fix it and Assemble."
            : `${typeof language === "object" ? `Assembly in ${own}, a set of your own (docs/instruction-sets.md)` : ISA_PAGES[language ?? ""]}. Assemble writes the program and resets the circuit.`);
  const digits = Math.ceil(address / 4);
  const total = data?.length ?? 0;
  // ADR 0039: the word at the ROM's address now. Only that number is read from the engine's state, so a run redraws
  // the listing only when the address moves.
  const rows = Array.isArray(listing) ? listing.length : 0;
  const path = usePath(part.id);
  const mark = useSim((s) => {
    const net = s.loaded?.portNets[path]?.addr;
    return net === undefined ? null : markedRow(s.nets?.[net], s.unknown[net] ?? 0, s.stale, rows);
  });
  const running = useSim((s) => s.running);
  const looking = useEditor(isLooking);
  const marked = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  // Brought into view inside the listing when the clock stands still (a Step, a Reset, a pause), never while running:
  // a run would fight the reader's own scrolling. Only the listing scrolls, never the inspector around it.
  useEffect(() => {
    const [row, list] = [marked.current, box.current];
    if (running || !row || !list) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [mark, running]);
  if (faults.length > 0) {
    return (
      <div className="field-hint field-error" role="alert">
        {`The table of ${own} has errors, so this program is neither assembled nor listed.${looking ? "" : " Correct it in Instruction sets…"}`}
        <AsmErrors errors={faults} />
      </div>
    );
  }
  return (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-source`}>
        Assembly
      </label>
      <textarea
        id={`${id}-source`}
        aria-describedby={`${id}-hint`}
        className="input memory-words"
        rows={8}
        spellCheck={false}
        maxLength={MAX_SOURCE}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setErrors([]);
          setStatus(null);
        }}
      />
      {errors.length > 0 ? (
        <div id={`${id}-hint`} className="field-hint field-error" role="alert">
          <AsmErrors errors={errors} />
        </div>
      ) : (
        <p id={`${id}-hint`} className="field-hint" role="status">
          {note}
        </p>
      )}
      <button type="button" className="button type-label" onClick={() => void run()}>
        Assemble
      </button>
      <p className="field-label" id={`${id}-listing`}>
        Disassembly
      </p>
      <div ref={box} className="memory-words listing" role="region" tabIndex={0} aria-labelledby={`${id}-listing`} aria-describedby={`${id}-mark`}>
        {listing === null
          ? "…"
          : listing === "unavailable"
            ? "Not available: the engine is not running."
            : listing.length === 0
              ? `Empty: every word reads 0${own === null ? ", which runs as NOP" : ""}.`
              : listing.map((line, a) => (
                  <div key={a} ref={a === mark ? marked : undefined} className={a === mark ? "is-marked" : undefined} aria-current={a === mark ? "true" : undefined}>
                    {`${a.toString(16).toUpperCase().padStart(digits, "0")}  ${line}`}
                  </div>
                ))}
        {Array.isArray(listing) && total > DUMP_WORDS && <div>{`… ${total - DUMP_WORDS} more words`}</div>}
      </div>
      <p id={`${id}-mark`} className="field-hint">
        Marked: the word at the ROM&apos;s address now, which in a CPU fetching from this ROM is the next instruction once its
        fetch has begun.
      </p>
    </div>
  );
}

/** Most words the inspector lists: a RAM's from the address asked for, a ROM's listing from its first (ADRs 0018, 0049). */
const DUMP_WORDS = 256;

/** A RAM's contents as the engine holds them (ADR 0018), asked for again after every state while shown. */
function RamDump({ part }: { part: CircuitComponent }) {
  const width = part.props.width ?? 1;
  const addressWidth = part.props.addressWidth ?? DEFAULT_ADDRESS;
  const total = 2 ** addressWidth;
  /** The first address listed (ADR 0049): this view's, not the file's. A screen's stays 0. */
  const [start, setStart] = useState(0);
  const nets = useSim((s) => s.nets);
  // This chip's own, wherever its sheet is shown (ADR 0052).
  const path = usePath(part.id);
  const own = useSim((s) => s.memory[path]);
  const hidden = useSim((s) => s.memoryUnknown[path]);
  const from = useSim((s) => s.memoryStart[path]);
  const id = useId();
  // Only the words shown cross from the worker, however large the RAM.
  // A screen's canvas reads its shown words into the same slot (ADR 0021): asking for as many keeps the two from alternating.
  const count = part.kind === "screen" ? screenSize(part.props).words : DUMP_WORDS;
  useEffect(() => readMemory(path, start, count), [path, start, count, nets]);
  // An answer for the address before is not shown under this one.
  const words = own && from === start ? [...own.slice(0, DUMP_WORDS)] : null;
  const range = `Words ${hex(start, addressWidth)} to ${hex(Math.min(start + Math.min(count, DUMP_WORDS), total) - 1, addressWidth)} of ${total}. `;
  return (
    <>
      {part.kind === "ram" && total > DUMP_WORDS && (
        <CommitField
          key={start}
          label="From address"
          saved={hex(start, addressWidth)}
          hint="The first address listed: decimal, 0x… or 0b…"
          problem={(value) => (parseValue(value, addressWidth) === null ? `Not an address from 0 to ${total - 1}.` : null)}
          onCommit={(value) => setStart(parseValue(value, addressWidth) ?? start)}
        />
      )}
      <div className="field">
        <p className="field-label" id={`${id}-label`}>
          Contents
        </p>
        {/* Focusable, so the list can be scrolled from the keyboard; named for screen readers. */}
        <pre className="memory-words" role="region" tabIndex={0} aria-label={part.kind === "screen" ? "Screen contents" : "RAM contents"}>
          {words === null ? "…" : words.length === 0 ? "Not simulated: the circuit has errors." : wordLines(words, width, hidden)}
        </pre>
        <p className="field-hint">
          {total > DUMP_WORDS ? range : ""}Written while the circuit runs; kept when you edit it; cleared by Reset and when something is opened.
        </p>
      </div>
    </>
  );
}

/** ADR 0038: a push button inside a component is not a pin, so only its live view can hold it (ADR 0052). */
function InnerButtons({ definition }: { definition?: string }) {
  const has = useEditor((s) => s.definitions.find((d) => d.id === definition)?.circuit.components.some((c) => c.kind === "button") ?? false);
  return has ? <p className="field-hint">Its push buttons are let go: look inside to press them.</p> : null;
}

/**
 * A push button's key and a Press button (ADR 0038). The key is set by pressing it in the field: a letter or digit,
 * by its place on the keyboard; Backspace or Delete clears it. Press holds the button while the pointer, Space or
 * Enter holds it.
 */
function ButtonFields({ part }: { part: CircuitComponent }) {
  const id = useId();
  // Press is one more hold, with the cap's pointers and the button's key: the canvas works out the value from all.
  const path = usePath(part.id);
  const pressed = useCanvasHints((s) => s.pressed === path);
  const looking = useEditor(isLooking);
  const { setBinding } = useEditor.getState();
  const hold = (on: boolean) => useCanvasHints.setState({ pressed: on ? path : null });
  // Let go when the inspector shows another part.
  useEffect(() => () => useCanvasHints.setState((s) => (s.pressed === path ? { pressed: null } : {})), [path]);
  const binding = part.props.binding;
  const keyboard = useEditor((s) => shownCircuit(s).components.some((c) => c.kind === "keyboard"));
  return (
    <>
      <fieldset className="look-only" disabled={looking}>
      <div className="field">
        <label className="field-label" htmlFor={id}>
          Key
        </label>
        <input
          id={id}
          className="input"
          readOnly
          value={binding ? bindingName(binding) : ""}
          placeholder="Press a letter or digit"
          aria-describedby={`${id}-hint`}
          onKeyDown={(e) => {
            if (e.key === "Tab" || e.ctrlKey || e.metaKey || e.altKey) return;
            e.preventDefault();
            if (e.key === "Escape") return e.currentTarget.blur();
            if (e.key === "Backspace" || e.key === "Delete") setBinding(part.id, null);
            else if (BINDING.test(e.code)) setBinding(part.id, e.code);
          }}
        />
        <p id={`${id}-hint`} className="field-hint">
          Press a letter or digit here to set it; Backspace clears it. It holds the button while the circuit has the keys:
          press its cap to give them.
          {binding && keyboard ? " A keyboard part on this sheet no longer gets this key." : ""}
        </p>
      </div>
      </fieldset>
      <button
        type="button"
        className="button type-label"
        aria-pressed={pressed}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          hold(true);
        }}
        onPointerUp={() => hold(false)}
        onPointerCancel={() => hold(false)}
        onLostPointerCapture={() => hold(false)}
        onKeyDown={(e) => {
          if ((e.key === " " || e.key === "Enter") && !e.repeat) {
            e.preventDefault();
            hold(true);
          }
        }}
        onKeyUp={(e) => {
          if (e.key === " " || e.key === "Enter") hold(false);
        }}
        onBlur={() => pressed && hold(false)}
      >
        Press
      </button>
    </>
  );
}

/** A screen's pixels per row (ADR 0021), and the picture they make. */
function ColumnsField({ part }: { part: CircuitComponent }) {
  const { columns, rows, words } = screenSize(part.props);
  const total = 2 ** (part.props.addressWidth ?? DEFAULT_ADDRESS) * (part.props.width ?? 1);
  const cut = total > columns * rows ? ` The first ${rows} rows are shown.` : "";
  return (
    <CommitField
      key={`columns:${columns}`}
      label="Columns"
      saved={String(columns)}
      hint={`Pixels per row, 1 to ${MAX_COLUMNS}: ${columns} × ${rows} pixels from ${words} words, most significant bit leftmost.${cut}`}
      problem={wholeNumber(MAX_COLUMNS)}
      inputMode="numeric"
      // One undoable edit; anything but a whole number in range leaves the columns as they were.
      onCommit={(value) => /^\s*\d+\s*$/.test(value) && useEditor.getState().setColumns(part.id, Number(value))}
    />
  );
}

/** The Fields field's hint: what the list means and how wide the bus is. */
function fieldsHint(fields: number[]) {
  const total = fields.reduce((sum, f) => sum + f, 0);
  return `Field widths, lowest bits first, separated by commas: ${total} of ${MAX_WIDTH} bits.`;
}

/**
 * A wide switch's value (ADR 0014): decimal, 0x… or 0b…, committed on Enter or blur, Escape cancels,
 * ↑ and ↓ step by 1. Not an edit, like a toggle. Focused when the switch is clicked on the canvas.
 */
function ValueField({ part }: { part: CircuitComponent }) {
  const width = part.props.width ?? 1;
  const value = useEditor((s) => s.inputs[part.id] ?? 0);
  const focus = useCanvasHints((s) => s.focusValue === part.id);
  /** What is being typed; null shows the stored value. */
  const [draft, setDraft] = useState<string | null>(null);
  const [wrong, setWrong] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (!focus) return;
    input.current?.focus();
    input.current?.select();
    useCanvasHints.setState({ focusValue: null });
  }, [focus]);
  const set = (next: number) => {
    useEditor.getState().setInput(part.id, next);
    setDraft(null);
    setWrong(false);
  };
  const commit = () => {
    if (draft === null) return;
    const parsed = parseValue(draft, width);
    if (parsed === null) setWrong(true);
    else set(parsed);
  };
  return (
    <div className="field">
      <label className="field-label" htmlFor={`${id}-input`}>
        Value
      </label>
      <input
        ref={input}
        id={`${id}-input`}
        aria-describedby={`${id}-hint`}
        aria-invalid={wrong}
        className="input type-value"
        value={draft ?? String(value)}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          setDraft(e.target.value);
          setWrong(false);
        }}
        onBlur={() => {
          // Leaving keeps a valid value; anything else stays, marked, until it is corrected or Escape drops it.
          if (draft === null) return;
          const parsed = parseValue(draft, width);
          if (parsed === null) return setWrong(true);
          useEditor.getState().setInput(part.id, parsed);
          setDraft(null);
          setWrong(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") commit();
          else if (e.key === "Escape") {
            // As in every field: first the old value back, then the keyboard to the canvas.
            if (draft === null && !wrong) focusCanvas();
            setDraft(null);
            setWrong(false);
          } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const from = (draft === null ? null : parseValue(draft, width)) ?? value;
            set(Math.min(Math.max(from + (e.key === "ArrowUp" ? 1 : -1), 0), maxValue(width)));
          }
        }}
      />
      <p id={`${id}-hint`} className={`field-hint${wrong ? " field-error" : ""}`} role={wrong ? "alert" : undefined}>
        {wrong
          ? `Not a value from 0 to ${maxValue(width)}.`
          : `${hex(value, width)}. Decimal, 0x… or 0b…; ↑ and ↓ step by 1.`}
      </p>
    </div>
  );
}

/** A part's label, or its kind and position among parts of that kind ("Switch 2"). */
function partName(components: CircuitComponent[], part: CircuitComponent) {
  return partNames(components).get(part.id) ?? `${kindName(part)}`;
}

/**
 * Names by parts array, while definitions (whose names name custom parts) are unchanged: built once per edit, however
 * many names are asked for (a waveform's lanes read them every frame).
 */
const namesOf = new WeakMap<CircuitComponent[], { definitions: number; names: Map<string, string> }>();
/**
 * Every part's name (see `partName`), in one pass: a list of many parts named one by one would count among all the
 * parts once per part, which at thousands of LEDs held each engine state up for seconds (ADR 0030).
 */
function partNames(components: CircuitComponent[]): Map<string, string> {
  const cached = namesOf.get(components);
  if (cached?.definitions === definitionsVersion()) return cached.names;
  const counts = new Map<string, number>();
  const names = new Map<string, string>();
  for (const part of components) {
    const kind = kindName(part);
    // Numbered among parts called the same, so registers and 1-bit flip-flops count apart.
    const same = `${part.kind}|${part.definition}|${kind}`;
    const n = (counts.get(same) ?? 0) + 1;
    counts.set(same, n);
    const label = part.props.label;
    // A label that only repeats the kind ("Clock" on a clock) is not said twice.
    const named = label && kind !== undefined && label.toLowerCase() === kind.toLowerCase() ? kind : `${kind} ${label}`;
    names.set(part.id, label ? named : `${kind} ${n}`);
  }
  namesOf.set(components, { definitions: definitionsVersion(), names });
  return names;
}

/** IDs of the definitions that hold state at any depth: a flip-flop, RAM or screen, or an instance of one that does. */
function statefulDefinitions(definitions: ReturnType<typeof liveDefinitions>): Set<string> {
  const byId = new Map(definitions.map((d) => [d.id, d]));
  const holds = new Map<string, boolean>();
  const holdsState = (id: string): boolean => {
    const known = holds.get(id);
    if (known !== undefined) return known;
    // Assumed not while it is being looked into: a definition cannot contain itself (the engine refuses it).
    holds.set(id, false);
    const parts = byId.get(id)?.circuit.components ?? [];
    const result = parts.some((c) => c.kind === "dff" || c.kind === "ram" || c.kind === "screen" || (c.kind === "custom" && holdsState(c.definition ?? "")));
    holds.set(id, result);
    return result;
  };
  return new Set(definitions.filter((d) => holdsState(d.id)).map((d) => d.id));
}

/**
 * The canvas is pixels only; this lists the open sheet's states for screen readers (and browser tests): the clock,
 * switches and keyboards, LEDs and seven-segment displays, flip-flops, each component holding state by its outputs
 * (ADR 0033), each ROM and RAM by its address and the word there, and each screen by how many pixels are on (ADR 0040).
 */
function Readout() {
  const circuit = useEditor(shownCircuit);
  const prefix = useEditor(shownPrefix);
  const components = circuit.components;
  // Selected as stored and combined here: on a definition's own sheet, `liveDefinitions` makes a new object each call.
  const stored = useEditor((s) => s.definitions);
  const sheet = useEditor((s) => s.sheet);
  const opens = useEditor((s) => s.opens);
  // Named once per edit, not per state.
  const names = partNames(components);
  const loaded = useSim((s) => s.loaded);
  const nets = useSim((s) => s.nets);
  // A bit the engine does not know reads X or Z (ADR 0035); "unknown" below means the engine has not reported yet.
  const hidden = useSim((s) => s.unknown);
  const stale = useSim((s) => s.stale);
  const value = (part: CircuitComponent, port: string, width = widthOf(part)) => {
    const net = loaded?.portNets[prefix + part.id]?.[port];
    const bits = net === undefined ? undefined : nets?.[net];
    // A chip's pin that no wire reaches, inside or out, is on no net (ADR 0052).
    if (prefix && loaded && !stale && net === undefined) return "not connected";
    return stale || net === undefined || bits === undefined ? "unknown" : showValue(bits, width, hidden[net] ?? 0);
  };
  // ADR 0040: a memory's address and the word there now, and a screen's lit pixels from the words read to draw it.
  const memories = components.filter((c) => c.kind === "rom" || c.kind === "ram");
  const screens = components.filter((c) => c.kind === "screen");
  const memory = useSim((s) => s.memory);
  const memoryUnknown = useSim((s) => s.memoryUnknown);
  // Inputs first, then outputs (ADR 0021: a keyboard is read as a switch, a seven-segment display as an LED), then what
  // holds state.
  const clock = components.find((c) => c.kind === "clock");
  const level = (part: CircuitComponent) => {
    const net = loaded?.portNets[prefix + part.id]?.out;
    const bit = net === undefined ? undefined : nets?.[net];
    return stale || bit === undefined ? "unknown" : bit ? "high" : "low";
  };
  const switches = components.filter((c) => c.kind === "switch" || c.kind === "keyboard");
  const buttons = components.filter((c) => c.kind === "button");
  const leds = components.filter((c) => c.kind === "led" || c.kind === "seg7");
  const flipFlops = components.filter((c) => c.kind === "dff");
  // Each output pin of each stateful component, in pin order, named by its LED's label ("output n" if none) and read by
  // its ID. Worked out once per edit: the readout renders again on every state.
  const registers = useMemo(() => {
    const definitions = prefix ? stored : liveDefinitions({ definitions: stored, sheet, circuit });
    const stateful = statefulDefinitions(definitions);
    return circuit.components
      .filter((c) => c.kind === "custom" && stateful.has(c.definition ?? ""))
      .flatMap((part) => {
        const inside = definitions.find((d) => d.id === part.definition)?.circuit;
        if (!inside) return [];
        return pinsOf(inside).outputs.flatMap(({ component }, i) => {
          const pin = inside.components.find((c) => c.id === component);
          return pin ? [{ part, pin, name: pin.props.label ?? `output ${i + 1}` }] : [];
        });
      });
  }, [stored, sheet, circuit, prefix]);
  const pinValue = (part: CircuitComponent, pin: CircuitComponent) => {
    const net = loaded?.portNets[prefix + part.id]?.[pin.id];
    const bits = net === undefined ? undefined : nets?.[net];
    return stale || net === undefined || bits === undefined ? "unknown" : showValue(bits, widthOf(pin), hidden[net] ?? 0);
  };
  return (
    // The role is said outright: Safari stops calling a list without markers one.
    <ul className="visually-hidden readout" role="list" aria-label="Inputs and outputs">
      {/* Keyed so a new sheet's rows go in as one: placed one by one, each looks through all the rows after it. */}
      <Fragment key={`${opens}/${prefix}`}>
        {clock && <li key={clock.id}>{`Clock: ${level(clock)}`}</li>}
        {switches.map((c) => (
          <li key={c.id}>{`${names.get(c.id)}: ${value(c, "out")}`}</li>
        ))}
        {buttons.map((c) => (
          <li key={c.id}>{`${names.get(c.id)}: ${value(c, "out") === "on" ? "held" : value(c, "out") === "off" ? "let go" : "unknown"}`}</li>
        ))}
        {leds.map((c) => (
          <li key={c.id}>{`${names.get(c.id)}: ${value(c, c.kind === "seg7" ? "seg" : "in")}`}</li>
        ))}
        {flipFlops.map((c) => (
          <li key={c.id}>{`${names.get(c.id)}: ${value(c, "q")}`}</li>
        ))}
        {registers.map(({ part, pin, name }) => (
          <li key={`${part.id}/${pin.id}`}>{`${names.get(part.id)} ${name}: ${pinValue(part, pin)}`}</li>
        ))}
        {memories.map((c) => (
          <li key={c.id}>
            {`${names.get(c.id)}: address ${value(c, "addr", c.props.addressWidth ?? DEFAULT_ADDRESS)}, ${c.kind === "rom" ? "word" : "data"} ${value(c, "out")}`}
          </li>
        ))}
        {screens.map((c) => {
          const words = memory[prefix + c.id];
          return <li key={c.id}>{`${names.get(c.id)}: ${stale || !words ? "unknown" : pixelsOn(words, memoryUnknown[prefix + c.id] ?? [], c.props)}`}</li>;
        })}
        {/* ADR 0038: the sheet's notes, which show only on the canvas, last. */}
        {circuit.notes.map((n) => (
          <li key={n.id}>{`Text: ${n.text}`}</li>
        ))}
      </Fragment>
    </ul>
  );
}

/**
 * A bus conflict in the sheet's words (ADR 0044): the engine names each buffer by its document ID, or its instance's
 * ID and the path inside, which for a part placed in the editor is a UUID. Each is named as the shown sheet names that part; one
 * elsewhere, with the chips it is in (ADR 0052).
 */
function conflictText(state: Sheets & Pick<EditorState, "inside">, d: Diagnostic): string {
  const prefix = shownPrefix(state);
  const { components } = shownCircuit(state);
  let text = d.message.replace(/^tri-state buffers /, "");
  for (const path of d.ids) {
    const id = cut(prefix, path);
    const part = components.find((c) => c.id === id);
    const name = id === null ? pathName(state, path) : part && partName(components, part) + path.slice(prefix.length + id.length);
    if (!name) continue;
    const escaped = path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Only where a buffer is named: first, or after ", " or " and ", and before its value.
    text = text.replace(new RegExp(`(?<=^|, | and )${escaped}(?= \\()`, "g"), () => name);
  }
  return `${text}.`;
}

// Plain sentences for the status bar; the engine's messages name opaque IDs, which the canvas highlights instead.
const PLAIN: Record<string, string> = {
  outputToOutput: "Outputs are wired together.",
  inputToInput: "Inputs are wired together with no output driving them.",
  multipleDrivers: "An input has more than one driver.",
  unconnectedInput: "An input is unconnected and reads 0.",
  unstable: "The circuit did not settle: a loop keeps oscillating.",
  unsettled: "A loop did not settle: its outputs are unknown.",
  widthMismatch: "Ports of different widths are wired together.",
  unmatchedLabel: "A label has no partner on its sheet.",
  invalidContents: "A ROM's words do not fit its width or its address space.",
  invalidWidth: "A part has a width or fields the engine cannot use.",
  unknownDefinition: "A component's definition is missing.",
  recursiveDefinition: "A component contains itself, so it cannot be built.",
  invalidPin: "A component has an invalid pin.",
  unknownPort: "A wire ends at a port its part does not have.",
  tooLarge: "The circuit is too large once its components are expanded.",
  invalidId: "An ID contains a slash, which is kept for parts inside components.",
};

/** Whether the open project is saved (ADR 0029); not announced while all is well, as it changes with every edit. */
function SaveStatus() {
  const { available, savedAt, copied, error, projectId } = useProjects();
  if (available === false) return <span className="status-save status-warn">Not saved in this browser</span>;
  if (error)
    return (
      <span className="status-save status-warn" role="alert">
        {error}
      </span>
    );
  if (copied)
    return (
      <span className="status-save status-warn" role="alert">
        Another tab changed or deleted this project, so this work was saved as a copy.
      </span>
    );
  if (!projectId || !savedAt) return null;
  return <span className="status-save">{`Saved ${when(savedAt)}`}</span>;
}

/** Undo and Redo, for those who do not know the shortcuts. */
function HistoryControls() {
  const canUndo = useEditor((s) => s.past.length > 0 && !isLooking(s));
  const canRedo = useEditor((s) => s.future.length > 0 && !isLooking(s));
  return (
    <div className="tool-group" role="group" aria-label="History">
      <ToolButton
        icon="undo"
        label="Undo"
        tip={`Undo (${MOD}+Z)`}
        iconOnly
        className="button-icon"
        aria-keyshortcuts="Control+Z Meta+Z"
        disabled={!canUndo}
        onClick={() => useEditor.getState().undo()}
      />
      <ToolButton
        icon="redo"
        label="Redo"
        tip={`Redo (${MOD}+Shift+Z)`}
        iconOnly
        className="button-icon"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
        disabled={!canRedo}
        onClick={() => useEditor.getState().redo()}
      />
    </div>
  );
}

/** Run/Pause, Step, Reset and the run speed (ADR 0017): the worker runs the clock, the editor only asks. */
function RunControls() {
  const untilWhy = useId();
  const running = useSim((s) => s.running);
  const deltas = useSim((s) => s.deltas);
  const speed = useSim((s) => s.speed);
  const until = useSim((s) => s.until);
  const components = useEditor((s) => s.circuit.components);
  const opens = useEditor((s) => s.opens);
  // Any 1-bit LED on the open sheet can stop a run: an instruction step, a breakpoint, run to halt (ADR 0019).
  const leds = components.filter((c) => c.kind === "led" && (c.props.width ?? 1) === 1);
  const names = partNames(components);
  // A choice whose LED is gone (deleted, or another sheet opened) goes back to a plain run.
  const chosen = leds.some((c) => c.id === until) ? until : null;
  useEffect(() => {
    if (chosen !== until) setUntil(chosen);
  }, [chosen, until]);
  // ADR 0048: "." runs Next delta while delta stepping is on and the canvas has the keyboard.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // A held key does not repeat: each repeat would start another tick.
      if (e.key !== "." || e.repeat || e.ctrlKey || e.metaKey || e.altKey || !useSim.getState().deltas || !onCanvas(e.target) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      control("delta");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <div className="run-controls" role="group" aria-label="Simulation">
      {/* As wide for Pause as for Run, so the toolbar does not shift. */}
      <ToolButton
        icon={running ? "pause" : "run"}
        label={running ? "Pause" : "Run"}
        tip={running ? "Stop the clock here" : components.length === 0 ? "Place a part first" : "Start the clock"}
        className={`run-toggle ${running ? "is-running" : "button-primary"}`}
        unavailable={!running && components.length === 0}
        onClick={() => control(running ? "pause" : "run")}
        data-keeps-keys
      />
      {/* Nothing to step or reset on an empty sheet. */}
      <ToolButton
        icon="step"
        label="Step"
        tip={components.length === 0 ? "Place a part first" : "Advance one clock cycle"}
        unavailable={components.length === 0}
        onClick={() => control("step")}
        // ADR 0038: a button held by its key stays held across a Step.
        data-keeps-keys
      />
      <ToolButton
        icon="reset"
        label="Reset"
        tip={components.length === 0 ? "Place a part first" : "Clear the state and go back to cycle 0"}
        unavailable={components.length === 0}
        onClick={() => control("reset")}
        data-keeps-keys
      />
      {/* ADR 0048: while on, an input change and the next tick settle one delta per Next delta. */}
      <ToolButton
        icon="deltas"
        label="Deltas"
        tip={components.length === 0 ? "Place a part first" : deltas ? "Settle at once again" : "Settle one delta at a time"}
        unavailable={components.length === 0}
        aria-pressed={deltas}
        onClick={() => setDeltas(!deltas)}
        data-keeps-keys
      />
      {deltas && (
        <ToolButton
          icon="delta"
          label="Next delta"
          tip="Run one delta (.)"
          aria-keyshortcuts="."
          onClick={() => control("delta")}
          data-keeps-keys
        />
      )}
      <span className="toolbar-sep" aria-hidden="true" />
      <label className="run-speed">
        <span className="visually-hidden">Speed</span>
        <select className="input" value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
          {SPEEDS.map((s) => (
            <option key={s} value={s}>
              {s.toLocaleString("en")} Hz
            </option>
          ))}
        </select>
      </label>
      <span id={untilWhy} className="visually-hidden">
        Place a 1-bit LED to stop a run when it lights.
      </span>
      <label className="run-select">
        <span className="visually-hidden">Run until</span>
        <select
          className="input"
          value={chosen ?? ""}
          aria-disabled={leds.length === 0 || undefined}
          aria-describedby={leds.length === 0 ? untilWhy : undefined}
          onChange={(e) => setUntil(e.target.value || null)}
        >
          <option value="">Until paused</option>
          <Fragment key={opens}>
            {leds.map((c) => (
              <option key={c.id} value={c.id}>
                Until {names.get(c.id)} lights
              </option>
            ))}
          </Fragment>
        </select>
      </label>
    </div>
  );
}

/** Whether `parts`, or a definition they are instances of (at any depth), hold a clock or flip-flop; with `clockOnly`, a clock. */
function hasClocked(parts: CircuitComponent[], definitions: Definition[], clockOnly = false, seen = new Set<string>()): boolean {
  return parts.some((c) => {
    if (c.kind === "clock" || (c.kind === "dff" && !clockOnly)) return true;
    if (c.kind !== "custom" || !c.definition || seen.has(c.definition)) return false;
    seen.add(c.definition);
    const inner = definitions.find((d) => d.id === c.definition)?.circuit.components ?? [];
    return hasClocked(inner, definitions, clockOnly, seen);
  });
}

/** The ticks the readout's trace shows, and its pixels per tick. */
const TRACE_TICKS = 16;
const TRACE_STEP = 4;

/** The cycle and the clock's level, once the sheet has anything clocked (ADR 0017), over a small live trace of the clock. */
function CycleReadout() {
  const time = useSim((s) => s.time);
  const components = useEditor((s) => s.circuit.components);
  const definitions = useEditor((s) => s.definitions);
  if (!hasClocked(components, definitions)) return null;
  const high = time % 2 === 1;
  // The clock is high on odd ticks: the trace needs only that, newest at the right.
  const ticks = Array.from({ length: TRACE_TICKS }, (_, i) => time - TRACE_TICKS + 1 + i).filter((t) => t >= 0);
  const x = (t: number) => (t - (time - TRACE_TICKS + 1)) * TRACE_STEP;
  const y = (t: number) => (t % 2 === 1 ? 2 : 10);
  return (
    // Outside the status region, which it would flood while running.
    <span className="cycle-readout">
      {time > 0 && (
      <svg className="cycle-trace" viewBox={`0 0 ${TRACE_TICKS * TRACE_STEP} 12`} width={TRACE_TICKS * TRACE_STEP} height="12" aria-hidden="true">
        <path className="cycle-low" d={ticks.map((t, i) => `${i ? "V" : `M${x(t)} `}${y(t)}H${x(t) + TRACE_STEP}`).join("")} />
        {/* A clock at 1 is a logic 1: amber, as on a wire. */}
        <path className="cycle-high" d={ticks.flatMap((t) => (t % 2 === 1 ? [`M${x(t)} 2H${x(t) + TRACE_STEP}`] : [])).join("")} />
      </svg>
      )}
      <span>
        Cycle {Math.floor((time + 1) / 2)}, clock {high ? "high" : "low"}
      </span>
    </span>
  );
}

function StatusBar() {
  const status = useSim((s) => s.status);
  const error = useSim((s) => s.error);
  const loaded = useSim((s) => s.loaded);
  const runtime = useSim((s) => s.runtime);
  const components = useEditor((s) => s.circuit.components);
  // Problems are named and selected on the sheet shown (ADR 0052); the rest is about the circuit simulated.
  const sheets = useEditor(useShallow(({ circuit, definitions, inside }) => ({ circuit, definitions, inside })));
  const shown = shownCircuit(sheets).components;
  const prefix = useEditor(shownPrefix);
  const empty = components.length === 0;
  const nets = useSim((s) => s.nets);
  const stale = useSim((s) => s.stale);
  const running = useSim((s) => s.running);
  const stopped = useSim((s) => s.stopped);
  const time = useSim((s) => s.time);
  const deltas = useSim((s) => s.deltas);
  // A held settle (ADR 0048), once the engine has reported on the current document.
  const held = useSim((s) => (s.stale ? null : s.held));
  const heldParts = held ? cutSorted(prefix, held.parts).length : 0;
  const definitions = useEditor((s) => s.definitions);
  // The cycle counter and clock level, once the sheet has anything clocked, inside components too (ADR 0017).
  const clocked = hasClocked(components, definitions);
  const hovered = useCanvasHints((s) => s.wire);
  // A bus under the pointer: its value, as "8 bits: 44, 0x2C" (ADR 0014).
  const bits = hovered === null || stale ? 1 : (loaded?.wireWidths[hovered] ?? 1);
  const net = hovered === null ? undefined : loaded?.wireNets[hovered];
  const probed = bits > 1 && net !== undefined ? nets?.[net] : undefined;
  const probedUnknown = useSim((s) => (net === undefined ? 0 : (s.unknown[net] ?? 0)));
  // While a part is armed, how to place it.
  // A keyboard part with the keys says so, and how to give them back (ADR 0021).
  const keyboard = useCanvasHints((s) => s.keyboard);
  // ADR 0038: keys bound to push buttons on the sheet, said while the circuit has the keys.
  const buttonKeys = useCanvasHints((s) => s.buttons);
  const boundKeys = [...new Set(shown.flatMap((c) => (c.kind === "button" && c.props.binding ? [bindingName(c.props.binding)] : [])))];
  const bound = boundKeys.length > 0 ? `${boundKeys.join(", ")} ${boundKeys.length === 1 ? "holds" : "hold"} buttons` : "";
  const short = useSim((s) => s.short);
  const shortPart = short ? pathName(sheets, short) : undefined;
  // A part's new size that would have put a port on a junction (ADR 0038).
  const refusal = useEditor((s) => s.refusal);
  const placing = useEditor((s) =>
    s.armedLabel
      ? "Placing a label: click a grid point. Esc cancels."
      : s.armedNote
        ? "Placing text: click where it starts. Esc cancels."
        : s.armed &&
        `Placing ${kindName({ kind: s.armed, definition: s.armedDefinition ?? undefined, props: { width: s.armedWidth } })}: click to place it, R turns it. Esc cancels.`,
  );

  const diagnostics = [...(loaded?.diagnostics ?? []), ...runtime];
  const errors = diagnostics.filter((d) => d.severity === "error");
  // A loop is reported once as an error; while its X remains, every later settle carries a warning instead (ADR 0035).
  const unsettled = diagnostics.find((d) => d.code === "unsettled");
  // A run goes on past the warning, and reads Running while it does.
  const unstable = errors.some((d) => d.code === "unstable") || (unsettled !== undefined && !running);
  // Why the last run ended by itself (ADR 0021): its LED, while the sheet still has it, or the loop that did not settle,
  // which keeps the unstable diagnostic and its part names after "Stopped: ".
  const lit = stopped?.reason === "lit" ? components.find((c) => c.id === stopped.led) : undefined;
  const why = !running && lit && errors.length === 0 ? `Stopped: ${partName(components, lit)} lit.` : null;
  const stoppedUnstable = !running && stopped?.reason === "unstable" && unstable ? "Stopped: " : "";
  const [state, tone] =
    status === "error"
      ? ["Engine error", "danger"]
      : status === "loading"
        ? ["Starting", "muted"]
        : held
          ? ["Settling", "caution"]
          : unstable
          ? ["Unstable", "danger"]
          : errors.length > 0
            ? ["Invalid", "danger"]
            : empty
              ? ["No circuit", "muted"]
              : running
                ? ["Running", "ok"]
                : why
                  ? ["Stopped", "ok"]
                  : diagnostics.length > 0
                    ? [`Settled, ${diagnostics.length} ${diagnostics.length === 1 ? "warning" : "warnings"}`, "caution"]
                    : ["Settled", "ok"];
  const first = errors[0] ?? unsettled ?? diagnostics[0];
  // The parts of a problem by name: those on the shown sheet, or, when it is nowhere on it, each with the chips it is in.
  // In brief, for the bar: the labelled ones, or the first elsewhere.
  const partsOf = (paths: string[], brief = false) => {
    const ids = new Set(cutAll(prefix, paths));
    if (ids.size > 0) return shown.filter((c) => ids.has(c.id) && (!brief || c.props.label)).map((c) => partName(shown, c));
    const names = [...new Set(paths.slice(0, brief ? 1 : NAMED_ELSEWHERE).map((path) => pathName(sheets, path)))];
    return brief || paths.length <= NAMED_ELSEWHERE ? names : [...names, `and ${paths.length - NAMED_ELSEWHERE} more`];
  };
  // Name the labelled parts involved; unlabelled ones are highlighted on the canvas.
  // A bus conflict names its buffers in its own sentence.
  const named = first && first.code !== "busConflict" ? partsOf(first.ids, true) : [];
  // Every problem, in plain words: one row per distinct problem, with how often it occurs and the items it is about.
  const details = useRef<HTMLDialogElement>(null);
  const detailsId = useId();
  const describe = (d: (typeof diagnostics)[number]) => {
    // A bus conflict names its buffers, with their values, in its own sentence (ADR 0044).
    if (d.code === "busConflict") return conflictText(sheets, d);
    const parts = partsOf(d.ids);
    return `${PLAIN[d.code] ?? d.message}${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`;
  };
  const problems: { text: string; count: number; ids: string[] }[] = [];
  for (const d of diagnostics) {
    const text = describe(d);
    const ids = cutAll(prefix, d.ids);
    const row = problems.find((p) => p.text === text);
    if (row) {
      row.count++;
      row.ids.push(...ids);
    } else problems.push({ text, count: 1, ids });
  }
  const message =
    status === "error"
      ? error
      : // A short press is news, until the next input or control: over who has the keys and warnings, not errors (ADR 0038).
        shortPart && errors.length === 0
        ? `${shortPart} was let go before a tick: parts clocked by the clock did not see it.`
        : keyboard
        ? `The keyboard has the keys: what you type goes to the circuit${bound ? `; ${bound}` : ""}. Esc, Tab or a click elsewhere gives them back.`
        : buttonKeys
          ? `The circuit has the keys: ${bound}. Esc, Tab or a click elsewhere gives them back.`
          : placing ||
            refusal ||
            (held &&
              `Delta ${held.delta} is next, ${heldParts === 0 ? "outside this chip" : `on ${heldParts} ${heldParts === 1 ? "part" : "parts"}`}. Next delta runs it; Step finishes the settle.`) ||
            why ||
          (first &&
        `${first.code === "unstable" || first.code === "unsettled" ? stoppedUnstable : ""}${first.code === "busConflict" ? conflictText(sheets, first) : (PLAIN[first.code] ?? first.message)}${named.length > 0 ? ` (${named.join(", ")})` : ""}${problems.length > 1 ? ` (+${problems.length - 1} more)` : ""}`) ||
          (deltas && !empty
            ? // The engine's next tick needs a clock part; a flip-flop alone has none to start (ADR 0048).
              hasClocked(components, definitions, true)
              ? "Delta stepping: change an input, or Next delta to start the next tick."
              : "Delta stepping: change an input to step its settle. With no clock, Next delta has no tick to start."
            : null) ||
          (clocked && !running && time > 0 && !empty ? "Clock paused." : null);

  // Said once, for what shows only on the canvas: time moved by Step or Reset, another sheet opened.
  const sheet = useEditor((s) => s.sheet);
  const said = useAnnouncement((s) => s.text);
  const last = useRef({ time, sheet, prefix });
  useEffect(() => {
    const { time: lastTime, sheet: lastSheet, prefix: lastPrefix } = last.current;
    last.current = { time, sheet, prefix };
    if (sheet !== lastSheet || prefix !== lastPrefix) {
      const state = useEditor.getState();
      const name = state.definitions.find((d) => d.id === sheet)?.name;
      const chip = chipNames(state).at(-1);
      announce(chip ? `Looking inside ${chip}, live.` : name ? `Editing ${name}.` : "Back on the main circuit.");
    } else if (time !== lastTime && !running && clocked) {
      announce(`Now at cycle ${Math.floor((time + 1) / 2)}, clock ${time % 2 === 1 ? "high" : "low"}.`);
    }
  }, [time, sheet, prefix, running, clocked]);
  const show = (ids: string[]) => {
    const circuit = shownCircuit(useEditor.getState());
    const known = new Set([...circuit.components, ...circuit.junctions, ...circuit.wires].map((item) => item.id));
    // A problem met twice names the same parts twice: select each once.
    useEditor.getState().select([...new Set(ids)].filter((id) => known.has(id)));
    details.current?.close();
    focusCanvas();
  };

  return (
    <footer className="statusbar">
      {/* Announced on change; the cycle counter, which changes many times a second while running, is not. */}
      <div className="status-live" role="status">
        <span className={`status-state status-${tone}${state === "Running" ? " status-running" : ""}`}>
          <span className="status-dot" aria-hidden="true" />
          {state}
        </span>
        <span className="status-message" title={diagnostics.map((d) => d.message).join("\n")}>
          {message}
        </span>
      </div>
      <p className="visually-hidden" aria-live="polite">
        {said}
      </p>
      {/* Follows the pointer, so it stays out of the status region. */}
      {probed !== undefined && <span className="status-probe">{probedUnknown ? `${bits} bits: ${hex(probed, bits, probedUnknown)}` : `${bits} bits: ${probed}, ${hex(probed, bits)}`}</span>}
      <SaveStatus />
      {/* Also when there is one: a narrow bar cuts the message short. */}
      {diagnostics.length > 0 && (
        <button type="button" className="button button-quiet status-more" onClick={() => details.current?.showModal()}>
          {problems.length === 1 ? "Details" : `All ${problems.length} problems`}
        </button>
      )}
      <CycleReadout />
      <Readout />
      <dialog ref={details} className="dialog" aria-labelledby={detailsId} onKeyDown={(e) => e.stopPropagation()}>
        <h2 id={detailsId} className="type-title dialog-title">
          {prefix ? "Problems in the circuit" : "Problems on this sheet"}
        </h2>
        <ul className="problem-list type-body">
          {problems.map(({ text, count, ids }) => (
            <li key={text}>
              <span>
                {text}
                {count > 1 && <span className="problem-count">{` ×${count}`}</span>}
              </span>
              {ids.length > 0 && (
                <button type="button" className="button button-quiet" onClick={() => show(ids)}>
                  Select
                </button>
              )}
            </li>
          ))}
        </ul>
        <div className="dialog-actions">
          <button type="button" className="button type-label" onClick={() => details.current?.close()}>
            Close
          </button>
        </div>
      </dialog>
    </footer>
  );
}
