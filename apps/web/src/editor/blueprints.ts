// Components added from another document (ADR 0027): the picked definitions and those they contain, merged into
// this document's. A definition already here with the same contents under the same ID, or under one numbered from it
// by an earlier add (`id-2`), is reused, so adding twice adds nothing; contents alone never match, since two empty or
// pins-only components are different work in progress. Any other definition gets an ID of its own, and the added
// definitions that contain it are rewritten to it. A name already here is numbered. The instruction sets their ROMs name
// come with them by the same rules (ADR 0053).
import { MAX_LABEL, MAX_SETS, setRef, type Circuit, type Definition, type InstructionSet, type SetRef } from "./document";

/**
 * `picked` and every definition they contain, contained ones first, each once. Iterative, so a deep chain cannot
 * overflow the stack; a source that reached here has no definition containing itself (`parseDocument`).
 */
export function withContents(source: Definition[], picked: string[]): Definition[] {
  const byId = new Map(source.map((d) => [d.id, d]));
  const order: Definition[] = [];
  const seen = new Set<string>();
  for (const id of picked) {
    const start = byId.get(id);
    if (!start || seen.has(id)) continue;
    seen.add(id);
    const path = [{ definition: start, next: 0 }];
    for (let top = path.at(-1); top; top = path.at(-1)) {
      const inner = top.definition.circuit.components[top.next++];
      if (!inner) {
        order.push(top.definition);
        path.pop();
        continue;
      }
      const child = inner.kind === "custom" && inner.definition ? byId.get(inner.definition) : undefined;
      if (child && !seen.has(child.id)) {
        seen.add(child.id);
        path.push({ definition: child, next: 0 });
      }
    }
  }
  return order;
}

/** The instruction sets of `sets` that a ROM in `definitions` names. */
export function setsOf(definitions: Definition[], sets: InstructionSet[]): InstructionSet[] {
  const named = new Set(definitions.flatMap((d) => d.circuit.components.map((c) => c.props.isa)));
  return sets.filter((s) => named.has(setRef(s.id)));
}

/** Instances in `circuit` of the definitions `ids` renames, pointing at their new IDs; and its ROMs at `sets`' new ones. */
const rewire = (circuit: Circuit, ids: Map<string, string>, sets: Map<string | undefined, SetRef>): Circuit => ({
  ...circuit,
  components: circuit.components.map((c) => {
    const id = c.definition && ids.get(c.definition);
    const isa = sets.get(c.props.isa);
    if (isa && isa !== c.props.isa) return { ...c, props: { ...c.props, isa } };
    return id && id !== c.definition ? { ...c, definition: id } : c;
  }),
});

/** Whether `id` is `from`, or one numbered from it (`from-2`, `from-3`, …), where an earlier add put it. */
const numberedFrom = (id: string, from: string) => id.startsWith(`${from}-`) && /^\d+$/.test(id.slice(from.length + 1));

/** JSON with every object's keys sorted, so equal contents compare equal however they were built. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );

/** The first of `wanted`, `wanted-2`, `wanted-3`, … not taken. */
function freeId(wanted: string, taken: Set<string>) {
  for (let n = 1; ; n++) {
    const id = n === 1 ? wanted : `${wanted}-${n}`;
    if (!taken.has(id)) return id;
  }
}

/** The first of `wanted`, `wanted 2`, `wanted 3`, … not taken, cut so that it fits `MAX_LABEL` characters. */
function freeName(wanted: string, taken: Set<string>) {
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? "" : ` ${n}`;
    const name = [...wanted].slice(0, MAX_LABEL - suffix.length).join("").trimEnd() + suffix;
    if (!taken.has(name)) return name;
  }
}

/**
 * What adding did: the definitions added, under their IDs and names here, those already here that were reused, and the
 * instruction sets added. `refusal`: why nothing was.
 */
export type Added = { added: Definition[]; reused: Definition[]; sets: InstructionSet[]; refusal?: string };

/**
 * Adds `picked` from `source`, and the definitions they contain, to `target` (ADR 0027), with the sets of `sets.source`
 * their ROMs name (ADR 0053). `target` is not changed.
 */
export function addDefinitions(
  target: Definition[],
  source: Definition[],
  picked: string[],
  sets: { target: InstructionSet[]; source: InstructionSet[] } = { target: [], source: [] },
): Added {
  const wanted = withContents(source, picked);
  // Sets first: a component is the same as one here only once its ROMs name the sets here.
  const refs = new Map<string | undefined, SetRef>();
  const newSets: InstructionSet[] = [];
  const takenSetIds = new Set(sets.target.map((s) => s.id));
  const takenSetNames = new Set(sets.target.map((s) => s.name));
  for (const set of setsOf(wanted, sets.source)) {
    const same = (s: InstructionSet) => s.width === set.width && s.text === set.text;
    // Those just placed too: two sets of the source may be the same one, and the next add would find them so.
    const all = [...sets.target, ...newSets];
    const here = all.find((s) => s.id === set.id && same(s)) ?? all.find((s) => numberedFrom(s.id, set.id) && same(s));
    const id = here?.id ?? freeId(set.id, takenSetIds);
    refs.set(setRef(set.id), setRef(id));
    if (here) continue;
    const name = freeName(set.name, takenSetNames);
    takenSetIds.add(id);
    takenSetNames.add(name);
    newSets.push({ ...set, id, name });
  }
  if (sets.target.length + newSets.length > MAX_SETS) {
    return { added: [], reused: [], sets: [], refusal: `Nothing was added: the project would have more than ${MAX_SETS} instruction sets.` };
  }
  const ids = new Map<string, string>();
  const takenIds = new Set(target.map((d) => d.id));
  const takenNames = new Set(target.map((d) => d.name));
  const result: Added = { added: [], reused: [], sets: newSets };
  const contentsHere = new Map(target.map((d) => [d, canonical(d.circuit)]));
  for (const definition of wanted) {
    // Contained ones come first, so their IDs here are known.
    const circuit = rewire(definition.circuit, ids, refs);
    const contents = canonical(circuit);
    const same = (d: Definition) => contentsHere.get(d) === contents;
    const here = target.find((d) => d.id === definition.id && same(d)) ?? target.find((d) => numberedFrom(d.id, definition.id) && same(d));
    if (here) {
      ids.set(definition.id, here.id);
      result.reused.push(here);
      continue;
    }
    const id = freeId(definition.id, takenIds);
    const name = freeName(definition.name, takenNames);
    takenIds.add(id);
    takenNames.add(name);
    ids.set(definition.id, id);
    result.added.push({ id, name, circuit });
  }
  return result;
}
