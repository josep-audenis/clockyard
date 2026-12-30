// ADR 0038: when each push button held went to 1, so a release at that same tick while a run is going can be
// reported. No tick between press and release means no clock edge fell while it was held.

type Parts = { components: { id: string; kind: string; definition?: string }[] };
/**
 * Whether the part at a full path (ADR 0052) is a push button. Looked up when asked: a list of every button in every chip
 * could be longer than the engine lets a circuit grow.
 */
export function isButton(circuit: Parts & { definitions?: (Parts & { id: string })[] }, path: string): boolean {
  const chips = path.split("/");
  const id = chips.pop();
  let sheet: Parts | undefined = circuit;
  for (const chip of chips) {
    const definition: string | undefined = sheet?.components.find((c) => c.id === chip)?.definition;
    sheet = circuit.definitions?.find((d) => d.id === definition);
  }
  return sheet?.components.some((c) => c.id === id && c.kind === "button") ?? false;
}

/** Notes the button values of one `setInputs`, at tick `now`; returns the buttons let go at the tick they went to 1. */
export function notePresses(
  pressedAt: Map<string, number>,
  buttons: { has(path: string): boolean },
  values: Record<string, number>,
  now: number,
  running: boolean,
): string[] {
  const short: string[] = [];
  for (const [id, value] of Object.entries(values)) {
    if (!buttons.has(id)) continue;
    if (value === 1 && !pressedAt.has(id)) pressedAt.set(id, now);
    if (value === 0 && pressedAt.has(id)) {
      if (running && pressedAt.get(id) === now) short.push(id);
      pressedAt.delete(id);
    }
  }
  return short;
}
