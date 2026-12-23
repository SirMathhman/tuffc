// Links the source modules that a run reaches into one program. Each folder of a module name becomes a namespace, and each module
// a module at its leaf, so lib::Main is the module Main in the namespace lib. The entry module's source ends the program.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import { TokenKind, tokenize } from "./syntax/tokenize.ts";

/** The separator of the parts of a module name, as in lib::Main. */
const SEPARATOR = "::";

/** The kind of a name in the linked program. */
enum MemberKind {
  Module = "module",
  Namespace = "namespace",
}

/** A module in the linked program, which holds source text. */
interface ModuleMember {
  readonly kind: MemberKind.Module;
  readonly source: string;
}

/** A namespace in the linked program, which holds names. */
interface NamespaceMember {
  readonly kind: MemberKind.Namespace;
  readonly members: Map<string, Member>;
}

type Member = ModuleMember | NamespaceMember;

/** Whether a module that the run reaches is still being linked, or is linked. */
enum Visit {
  Open = "open",
  Done = "done",
}

/** The modules a run reaches, each after the modules it reaches, and which modules each reaches. */
interface Reach {
  readonly order: readonly string[];
  readonly reaches: ReadonlyMap<string, readonly string[]>;
}

/** The path tokens of a source text, each a module name that the text may reach. */
function pathsOf(source: string): Result<readonly string[], InterpretTuffError> {
  const tokens = tokenize(source);
  if (!tokens.ok) return tokens;

  return ok(tokens.value.flatMap((token) => (token.kind === TokenKind.Path ? [token.text] : [])));
}

/** The names a path reaches: each name that the path is, or that a namespace of the path is. */
function namesReachedBy(path: string, names: readonly string[]): readonly string[] {
  return names.filter((name) => path === name || path.startsWith(`${name}${SEPARATOR}`));
}

/** The error for a module that reaches one still being linked, which would make the imports a cycle. */
function cycleError(from: string, to: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ModuleCycle,
    FILES.interpretTuff,
    echoInput(from),
    `the module "${echoInput(from)}" reaches "${echoInput(to)}", which is still being linked, so the modules form a cycle`,
    "a module can only be declared after the modules it reaches, and a cycle has no such order.",
    "remove one of the references, so that no module reaches a module that reaches it back.",
  );
}

/** The error for a folder and a module, or two modules, that would declare one name in the linked program. */
function clashError(name: string, segment: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ModuleLayout,
    FILES.interpretTuff,
    echoInput(name),
    `the name "${echoInput(segment)}" of the module "${echoInput(name)}" is already declared in its folder`,
    "each name of a folder declares one member, so a folder and a module cannot share a name.",
    "rename one of the modules, so that every name in the linked program is unique.",
  );
}

/** The error for a module that reaches a module declared after it, since the folders of the two depend on each other. */
function orderError(from: string, to: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ModuleLayout,
    FILES.interpretTuff,
    echoInput(from),
    `the module "${echoInput(from)}" reaches "${echoInput(to)}", which is declared after it`,
    "a namespace is declared in one block, and a module reaches only the namespaces declared before it, so these folders cannot be ordered.",
    "move the modules that reach each other into one folder, so that one block declares them all.",
  );
}

/** The error for an entry name that is not a key of the modules, which are the only source a run reads. */
function unknownEntryError(entry: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownModule,
    FILES.interpretTuff,
    echoInput(entry),
    `no source module is named "${echoInput(entry)}"`,
    "the entry name is not a key of the module set that was given.",
    "pass the name of one of the given source modules as the entry, or add the entry's source to the set.",
  );
}

/** Finds the modules that the entry reaches, each after the modules it reaches. The entry itself is never in the order. */
function reachFrom(entry: string, modules: Readonly<Record<string, string>>): Result<Reach, InterpretTuffError> {
  const names = Object.keys(modules);
  const state = new Map<string, Visit>([[entry, Visit.Open]]);
  const reaches = new Map<string, readonly string[]>();
  const order: string[] = [];

  const visit = (name: string, source: string): Result<void, InterpretTuffError> => {
    const paths = pathsOf(source);
    if (!paths.ok) return paths;

    const targets = [...new Set(paths.value.flatMap((path) => namesReachedBy(path, names)))];
    reaches.set(name, targets);
    for (const target of targets) {
      const status = state.get(target);
      if (status === Visit.Open) return err(cycleError(name, target));
      if (status === undefined) {
        state.set(target, Visit.Open);
        const linked = visit(target, modules[target] ?? "");
        if (!linked.ok) return linked;

        state.set(target, Visit.Done);
        order.push(target);
      }
    }

    return ok(undefined);
  };

  const entered = visit(entry, modules[entry] ?? "");
  if (!entered.ok) return entered;

  return ok({ order, reaches });
}

/** Declares each reached module at its folder's place in a tree, in the order the modules were reached. */
function treeOf(order: readonly string[], modules: Readonly<Record<string, string>>): Result<Map<string, Member>, InterpretTuffError> {
  const root = new Map<string, Member>();
  for (const name of order) {
    const parts = name.split(SEPARATOR);
    const leaf = parts.at(-1) ?? name;
    const folders = parts.slice(0, -1);

    let level = root;
    for (const folder of folders) {
      const existing = level.get(folder);
      if (existing === undefined) {
        const created = new Map<string, Member>();
        level.set(folder, { kind: MemberKind.Namespace, members: created });
        level = created;
      } else if (existing.kind === MemberKind.Namespace) {
        level = existing.members;
      } else {
        return err(clashError(name, folder));
      }
    }

    if (level.has(leaf)) return err(clashError(name, leaf));

    level.set(leaf, { kind: MemberKind.Module, source: modules[name] ?? "" });
  }

  return ok(root);
}

/** The text of the members of a level. A member of the top level is not out, and a member below it is. */
function render(members: ReadonlyMap<string, Member>, top: boolean): string {
  const prefix = top ? "" : "out ";

  return [...members]
    .map(([name, member]) =>
      member.kind === MemberKind.Module ? `${prefix}module ${name} {\n${member.source}\nthis\n}` : `${prefix}namespace ${name} {\n${render(member.members, false)}\n}`,
    )
    .join("\n");
}

/** The full name of each module in the order the text declares them. */
function declarationOrder(members: ReadonlyMap<string, Member>, folders: readonly string[]): readonly string[] {
  return [...members].flatMap(([name, member]) => (member.kind === MemberKind.Module ? [[...folders, name].join(SEPARATOR)] : declarationOrder(member.members, [...folders, name])));
}

/**
 * The program that a run of the entry module compiles: the namespaces of the reached modules, then the entry's source. A
 * module that no reference reaches is never read. Without a reached module, the program is the entry's source alone.
 */
export function linkSourceModules(entry: string, modules: Readonly<Record<string, string>>): Result<string, InterpretTuffError> {
  if (!Object.hasOwn(modules, entry)) return err(unknownEntryError(entry));

  const reached = reachFrom(entry, modules);
  if (!reached.ok) return reached;

  const tree = treeOf(reached.value.order, modules);
  if (!tree.ok) return tree;

  const declared = [...reached.value.reaches].filter(([name]) => name !== entry);
  const position = new Map(declarationOrder(tree.value, []).map((name, index) => [name, index]));

  for (const [from, targets] of declared) {
    for (const target of targets) {
      if ((position.get(target) ?? 0) >= (position.get(from) ?? 0)) return err(orderError(from, target));
    }
  }

  const namespaces = render(tree.value, true);

  return ok(namespaces === "" ? (modules[entry] ?? "") : `${namespaces}\n${modules[entry] ?? ""}`);
}
