// The move check's walk of a method, and what the methods after it do when they call it by name.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../../../diagnostics/result.ts";
import { TypeKind, type OutFnStatement } from "../../../syntax/base/ast.ts";
import { signatureKey, type FnSignature } from "../../calls/signature/signature.ts";
import { isStructKind } from "../../types/base/kinds.ts";
import { kindOfType } from "../../types/type-test.ts";
import { borrowConflicts, EventKind } from "../state/borrow-conflicts.ts";
import { declare, declareEntry, loansOf, usable, type Flow, type OuterAccess, type Summary, withEffects, takenBefore } from "../state/flow.ts";
import { endValues, hasDrop, reachableFamilies, takenWithDrop, takenFamilies, takesOutside } from "../drops/drop-effects.ts";
import { NO_LOANS } from "../state/loans.ts";
import { walkBody, type Walk } from "../state/walk-exits.ts";

/** A field that a method body moved, and the families of its drops. */
interface MovedField {
  readonly name: string;
  readonly families: readonly string[];
}

/** The name under which the walk keeps what a method does to the fields, for the methods declared after it. */
const METHOD_ENTRY = "method ";

/** The key under which the walk keeps what a method does. */
export function methodEntryKey(name: string): string {
  return signatureKey(`${METHOD_ENTRY}${name}`);
}

/**
 * Walks the body of an out fn. The body runs on its own copies of the fields and params, which are declared here with no
 * loans, so its moves and borrows do not reach the names of the fn that declares it. What it does to the fields is kept, and
 * a later method that calls it does the same to its own copies.
 */
export function walkOutFn(source: string, stmt: OutFnStatement, flow: Flow, walk: Walk): Result<Flow, InterpretTuffError> {
  const mark = flow.next;
  let inside = flow;
  const fields = new Map<number, string>();
  for (const [name, entry] of flow.scope) {
    if (entry.out !== true) continue;

    fields.set(inside.next, name);
    inside = declare(inside, name, entry.kind, NO_LOANS);
  }

  inside = withSiblings(inside, fields, flow.fnStart ?? 0);
  if (stmt.receiver !== undefined) inside = declare(inside, stmt.receiver.name, kindOfType(stmt.receiver.type), NO_LOANS);
  for (const param of stmt.params) inside = declare(inside, param.name, kindOfType(param.type), NO_LOANS);

  return walkBody(source, stmt.body, { ...inside, fnStart: mark }, walk).andThen((body) => {
    // A parameter or a receiver that owns its value drops it as the body ends, unless the body moved it out.
    const byValue = stmt.receiver === undefined || stmt.receiver.type.kind === TypeKind.Ref ? stmt.params : [stmt.receiver, ...stmt.params];
    const owned = byValue.flatMap((param) => {
      const entry = inside.scope.get(param.name);
      return entry === undefined || !usable(body, entry.id) ? [] : reachableFamilies(entry.kind);
    });
    return endValues(source, body, owned).andThen((walked) => {
      const events = walked.events.slice(flow.events.length);
      const conflict = borrowConflicts(source, events);
      if (conflict !== undefined) return err(conflict);

      if ([...walked.result.keys()].some((owner) => owner >= mark)) return err(borrowedResult(source, stmt.name));

      // A call of another module must not leave that module a reference to what this call ends.
      const kept = (stmt.name === "drop" ? [] : [...walked.scope]).find(([, entry]) => entry.id < mark && entry.kind !== undefined && isStructKind(entry.kind) && entry.kind.struct.module === true && loansOf(walked, entry.id).size > loansOf(flow, entry.id).size);
      if (kept !== undefined) return err(storedInModule(source, stmt.name, kept[0]));

      const gone = movedFields(walked, fields);
      const dropping = gone.find((field) => field.families.some((family) => hasDrop(walked, family)));
      if (dropping !== undefined) return err(fieldMoved(source, stmt.name, dropping.name));

      // A method may be called any number of times, so what it takes from outside gets a second owner.
      const taken = takenBefore(events, mark);
      const outer = takenWithDrop(walked, taken);
      if (outer !== undefined) return err(takesOutside(source, `the out fn "${echoInput(stmt.name)}"`, outer));

      const accesses = events.flatMap((event): readonly OuterAccess[] => {
        const name = event.kind === EventKind.Access ? fields.get(event.owner) : undefined;
        return event.kind === EventKind.Access && name !== undefined ? [{ name, owner: event.owner, write: event.write, moving: event.moving, exclusive: event.exclusive }] : [];
      });

      const families = (kind: EventKind): readonly string[] => [...new Set(events.flatMap((event) => (event.kind === kind && "family" in event ? [event.family] : [])))];
      // A field that is given away stays in the struct too, so a drop declared later finds it a second owner.
      const second = [...gone.flatMap((field) => field.families), ...takenFamilies(walked, taken)];
      const effects = { drops: families(EventKind.Ends), copies: [...families(EventKind.Copies), ...second], parts: families(EventKind.Parts) };
      const remembered = withEffects({ ...flow, next: walked.next, ownedDrops: walked.ownedDrops, effects: walked.effects }, stmt.name, effects);

      return ok(withMethodEntry(remembered, stmt, { accesses, uses: [], stores: [], params: [], ...effects }));
    });
  });
}

/** The flow with each method declared before this one callable by name, where a call does its accesses to the fields here. */
function withSiblings(inside: Flow, fields: ReadonlyMap<number, string>, start: number): Flow {
  const ids = new Map([...fields].map(([id, name]) => [name, id]));
  const prefix = signatureKey(METHOD_ENTRY);
  let current = inside;
  for (const [key, entry] of inside.scope) {
    if (!key.startsWith(prefix) || entry.id < start || entry.summary === undefined) continue;

    const accesses = entry.summary.accesses.flatMap((access) => {
      const owner = ids.get(access.name);
      return owner === undefined ? [] : [{ ...access, owner }];
    });
    current = declareEntry(current, signatureKey(key.slice(prefix.length)), { ...entry, id: current.next, summary: { ...entry.summary, accesses } }, NO_LOANS);
  }

  return current;
}

/** The flow that remembers what a method does to the fields. */
function withMethodEntry(flow: Flow, stmt: OutFnStatement, summary: Summary): Flow {
  const result = stmt.returnType;
  if (result === undefined) return flow;

  const signature: FnSignature = { typeParams: [], params: stmt.params.map((param) => param.type), receiver: false, result, assigns: new Set<string>() };
  return declareEntry(flow, signatureKey(`${METHOD_ENTRY}${stmt.name}`), { id: flow.next, kind: undefined, signature, summary }, NO_LOANS);
}

/** The fields that the body moved, each with the families of the drops its value may run. */
function movedFields(body: Flow, fields: ReadonlyMap<number, string>): readonly MovedField[] {
  return [...fields].filter(([id]) => !usable(body, id)).map(([, name]) => ({ name, families: reachableFamilies(body.scope.get(name)?.kind) }));
}

function storedInModule(source: string, method: string, module: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.moves,
    echoInput(source),
    `the out fn "${echoInput(method)}" gives the module "${echoInput(module)}" a reference that it may keep`,
    "the module outlives the call, and what the method passes may end with it or be changed while the module holds it.",
    `pass "${echoInput(module)}" a value in "${echoInput(method)}", not a reference.`,
  );
}

function borrowedResult(source: string, method: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ReferenceMisuse,
    FILES.moves,
    echoInput(source),
    `the result of the out fn "${echoInput(method)}" borrows a field or a local of the method, which goes out of scope first`,
    "a method reads its own copies of the fields, which end with the call, so a reference to one would point at nothing.",
    `borrow a parameter of "${echoInput(method)}" instead, or give the value itself.`,
  );
}

function fieldMoved(source: string, method: string, field: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UseAfterMove,
    FILES.moves,
    echoInput(source),
    `the out fn "${echoInput(method)}" moves the field "${echoInput(field)}", whose struct has a drop`,
    "the struct keeps the field while it lives, so a moved copy would be dropped once by the caller and again by the struct.",
    `read a field of "${echoInput(field)}" in "${echoInput(method)}" instead, such as ${echoInput(field)}.v, or take a reference to it.`,
  );
}
