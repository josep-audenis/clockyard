import { useId, useRef, useState } from "react";
import { MAX_LABEL, MAX_SET_TEXT, MAX_WIDTH, normalizeName, setRef, type InstructionSet } from "../editor/document";
import { setUsers, useEditor } from "../editor/store";
import type { AsmError } from "../simulation/protocol";
import { checkTable } from "../simulation/sync";

/** What a new set starts with: the table's form, as comments (`docs/instruction-sets.md`). */
const FORM = `; One instruction a line: its name, its operands, = and its bits.
; n is a number or label, Ra a register, - a bit the CPU ignores.
; For words of 8 bits:
;   NOP          = 0000 ----
;   LDI n        = 0001 nnnn
;   LDR Ra, [Rb] = 0011 aabb
`;

const bits = (width: number) => `${width}-bit`;

/** Each set's name by ID, numbered where two have the same one (ADR 0053). */
export function setNames(sets: InstructionSet[]): Map<string, string> {
  const seen = new Map<string, number>();
  return new Map(
    sets.map((s) => {
      const n = (seen.get(s.name) ?? 0) + 1;
      seen.set(s.name, n);
      return [s.id, sets.filter((t) => t.name === s.name).length > 1 ? `${s.name} (${n})` : s.name];
    }),
  );
}

/** Errors of a table or a program, by line; one of the whole has none. */
export function AsmErrors({ errors }: { errors: AsmError[] }) {
  return (
    <ul className="asm-errors">
      {errors.map((e) => (
        <li key={`${e.line}:${e.message}`}>{e.line > 0 ? `Line ${e.line}: ${e.message}` : e.message}</li>
      ))}
    </ul>
  );
}

type Draft = { id: string; name: string; width: string; text: string };
const draftOf = (set: InstructionSet): Draft => ({ ...set, width: String(set.width) });

/**
 * The project's own instruction sets (ADR 0053): new, edit and delete, from the ROM `part`, which a new one is chosen
 * for. Nothing here changes a ROM's words, and nothing is undoable.
 */
export function InstructionSets({ part, width }: { part: string; width: number }) {
  const sets = useEditor((s) => s.instructionSets);
  const names = setNames(sets);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const id = useId();
  /** The set being edited: as it was when opened, and as typed. Kept if the browser closes the dialog on its own. */
  const [editing, setEditing] = useState<{ before: Draft; draft: Draft; isNew: boolean } | null>(null);
  const [errors, setErrors] = useState<AsmError[]>([]);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const edit = (draft: Draft, isNew: boolean) => {
    setEditing({ before: draft, draft, isNew });
    setErrors([]);
    setMessage(null);
    // The button used goes with its view: focus stays in the dialog, before the form.
    title.current?.focus();
  };
  const type = (change: Partial<Draft>) => {
    setEditing((e) => e && { ...e, draft: { ...e.draft, ...change } });
    setErrors([]);
  };
  const back = () => {
    setEditing(null);
    setErrors([]);
    // The control used is gone with its view: focus stays in the dialog.
    title.current?.focus();
  };
  const changed = editing !== null && (["name", "width", "text"] as const).some((key) => editing.draft[key] !== editing.before[key]);
  /** True when nothing typed is lost, or the person agrees to lose it. */
  const mayLeave = () => !changed || window.confirm("Close without saving the changes to this instruction set?");

  const save = async () => {
    if (!editing) return;
    const { before, draft, isNew } = editing;
    // Cleared first, so the same errors twice are announced twice.
    setErrors([]);
    // Only digits: the engine would cut 8.5 to 8. 0 is refused there, with the reason.
    const wide = /^\s*\d+\s*$/.test(draft.width) ? Math.min(Number(draft.width), MAX_WIDTH + 1) : 0;
    const found = await checkTable({ text: draft.text, width: wide });
    if (found.length > 0) return setErrors(found);
    const set = { id: draft.id, name: draft.name, width: wide, text: draft.text };
    const refusal = useEditor.getState().saveInstructionSet(set);
    if (refusal) return setErrors([{ line: 0, message: refusal }]);
    if (isNew) useEditor.getState().setIsa(part, setRef(draft.id));
    const users = isNew || (draft.text === before.text && String(wide) === before.width) ? [] : setUsers(useEditor.getState(), draft.id);
    const name = normalizeName(draft.name, "Instruction set");
    setMessage({
      text:
        users.length > 0
          ? `${name} saved. No ROM's words were changed: assemble again the programs that use it, in ${new Intl.ListFormat("en").format(users)}.`
          : isNew
            ? `${name} saved, and chosen for this ROM.`
            : `${name} saved.`,
      error: false,
    });
    back();
  };
  const remove = (set: InstructionSet) => {
    const { deleteInstructionSet } = useEditor.getState();
    // Asked only when it can go: a set in use is refused with the reason.
    const name = names.get(set.id) ?? set.name;
    if (setUsers(useEditor.getState(), set.id).length === 0 && !window.confirm(`Delete the instruction set ${name}? This cannot be undone.`)) return;
    const refusal = deleteInstructionSet(set.id);
    setMessage(refusal ? { text: refusal, error: true } : { text: `${name} deleted.`, error: false });
    if (!refusal) title.current?.focus();
  };

  return (
    <>
      <button
        type="button"
        className="button type-label"
        onClick={() => {
          setMessage(null);
          dialog.current?.showModal();
        }}
      >
        Instruction sets…
      </button>
      {/* Keys typed here are the dialog's, not part shortcuts. */}
      <dialog
        ref={dialog}
        className="dialog dialog-wide"
        aria-labelledby={`${id}-title`}
        onKeyDown={(e) => e.stopPropagation()}
        onCancel={(e) => {
          if (mayLeave()) back();
          else e.preventDefault();
        }}
      >
        <h2 ref={title} id={`${id}-title`} className="type-title dialog-title" tabIndex={-1}>
          {editing ? (editing.isNew ? "New instruction set" : "Edit instruction set") : "Instruction sets"}
        </h2>
        <p className="type-body dialog-text">
          An instruction set is a table that tells the assembler how to write a program for a CPU of your own
          (docs/instruction-sets.md). This table only turns text into words and back. What a word does is decided by your circuit.
        </p>
        {editing ? (
          <>
            <div className="set-fields">
              <div className="field">
                <label className="field-label" htmlFor={`${id}-name`}>
                  Name
                </label>
                <input id={`${id}-name`} className="input" value={editing.draft.name} maxLength={MAX_LABEL} spellCheck={false} onChange={(e) => type({ name: e.target.value })} />
              </div>
              <div className="field">
                <label className="field-label" htmlFor={`${id}-width`}>
                  Word width
                </label>
                <input
                  id={`${id}-width`}
                  className="input"
                  value={editing.draft.width}
                  maxLength={8}
                  inputMode="numeric"
                  aria-describedby={`${id}-width-hint`}
                  spellCheck={false}
                  onChange={(e) => type({ width: e.target.value })}
                />
                <p id={`${id}-width-hint`} className="field-hint">{`Bits, 1 to ${MAX_WIDTH}: the width of the ROMs it is for.`}</p>
              </div>
            </div>
            <div className="field">
              <label className="field-label" htmlFor={`${id}-table`}>
                Instructions
              </label>
              <textarea
                id={`${id}-table`}
                className="input memory-words set-table"
                spellCheck={false}
                maxLength={MAX_SET_TEXT}
                aria-invalid={errors.length > 0}
                aria-describedby={errors.length > 0 ? `${id}-errors` : undefined}
                value={editing.draft.text}
                onChange={(e) => type({ text: e.target.value })}
              />
              {errors.length > 0 && (
                <div id={`${id}-errors`} className="field-hint field-error set-errors" role="alert">
                  Not saved.
                  <AsmErrors errors={errors} />
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {sets.length === 0 && <p className="type-body dialog-text">This project has none of its own.</p>}
            <ul className="set-list">
              {sets.map((s) => {
                const name = names.get(s.id) ?? s.name;
                return (
                  <li key={s.id} className="type-body">
                    <span className="set-name">
                      {name} <span className="dialog-hint">{bits(s.width)}</span>
                    </span>
                    <button type="button" className="button type-label" aria-label={`Edit ${name}`} onClick={() => edit(draftOf(s), false)}>
                      Edit
                    </button>
                    <button type="button" className="button type-label" aria-label={`Delete ${name}`} onClick={() => remove(s)}>
                      Delete
                    </button>
                  </li>
                );
              })}
            </ul>
          </>
        )}
        <p className={`type-body dialog-text${message?.error ? " field-error" : ""}`} aria-live="polite">
          {message?.text}
        </p>
        <div className="dialog-actions">
          {editing ? (
            <>
              <button type="button" className="button button-primary type-label" onClick={() => void save()}>
                Save
              </button>
              <button type="button" className="button type-label" onClick={() => mayLeave() && back()}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button type-label" onClick={() => edit({ id: crypto.randomUUID(), name: "My instruction set", width: String(width), text: FORM }, true)}>
                New instruction set
              </button>
              <button type="button" className="button type-label" onClick={() => dialog.current?.close()}>
                Close
              </button>
            </>
          )}
        </div>
      </dialog>
    </>
  );
}
