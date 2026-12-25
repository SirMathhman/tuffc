// Links the source modules that a run reaches into one program. Each folder of a module name becomes a namespace, and each module
// a module at its leaf, so lib::Main is the module Main in the namespace lib. The entry module's source ends the program.
import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { MAX_SOURCE_LENGTH } from "./front-end.ts";
import { MODULE_MARK } from "../core/diagnostics/locate.ts";
import { TokenKind, tokenize, type PathToken, type Token } from "../core/syntax/base/tokenize.ts";
import { eachResult, whenResult } from "../core/diagnostics/result-loops.ts";
import { entryExports, type EntrySource } from "./exports/entry-exports.ts";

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
  readonly name: string;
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

/** A dependency between two names of one namespace: the name from must be declared after the name to. */
interface SiblingEdge {
  readonly from: string;
  readonly to: string;
  readonly fromName: string;
  readonly toName: string;
}

/** Whether the token at pos closes the braces of a let pattern: its "{" follows let, mut, or &, and not a struct's name. */
function closesLetPattern(tokens: readonly Token[], pos: number): boolean {
  if (tokens[pos]?.kind !== TokenKind.CloseBrace) return false;

  let open = pos - 1;
  while (open >= 0 && tokens[open]?.kind !== TokenKind.OpenBrace) open -= 1;

  const before = tokens[open - 1];
  return before?.kind === TokenKind.Ampersand || (before?.kind === TokenKind.Identifier && (before.text === "let" || before.text === "mut"));
}

/** Whether the path at index follows extern, so it names a native library, such as cli::tuffc, and no source module. */
function namesLibrary(tokens: readonly Token[], index: number): boolean {
  const before = tokens[index - 1];
  return before?.kind === TokenKind.Identifier && before.text === "extern";
}

/**
 * The names a source text may reach: each path token, each identifier that a dot follows, unless a dot comes before it, and the
 * value of a let pattern. So a module at the top level is reached by its name, as in Lib.x or let { x } = Lib;.
 */
function namesIn(tokens: readonly Token[]): readonly string[] {
  return tokens.flatMap((token, index) => {
    if (token.kind === TokenKind.Path) return namesLibrary(tokens, index) ? [] : [token.text];

    const before = tokens[index - 1];
    const after = tokens[index + 1];
    const taken = before?.kind === TokenKind.Equals && closesLetPattern(tokens, index - 2);
    const reaches = token.kind === TokenKind.Identifier && before?.kind !== TokenKind.Dot && (after?.kind === TokenKind.Dot || taken);

    return reaches ? [token.text] : [];
  });
}

/** The names of the source modules, and the length of the longest, past which no part of a path can be one. */
interface ModuleNames {
  readonly all: ReadonlySet<string>;
  readonly longest: number;
}

function moduleNames(names: readonly string[]): ModuleNames {
  return { all: new Set(names), longest: names.reduce((longest, name) => Math.max(longest, name.length), 0) };
}

/** The names a path reaches: each name that the path is, or that a namespace of the path is. */
function namesReachedBy(path: string, names: ModuleNames): readonly string[] {
  // Each leading part of the path is looked up, so the cost does not grow with the number of modules.
  const reached: string[] = [];
  for (let end = path.indexOf(SEPARATOR); ; end = path.indexOf(SEPARATOR, end + SEPARATOR.length)) {
    const part = end === -1 ? path : path.slice(0, end);
    if (part.length > names.longest) return reached;
    if (names.all.has(part)) reached.push(part);
    if (end === -1) return reached;
  }
}

/** Whether the braces of the tokens pair up, with none closed before it is opened. */
function isBalanced(tokens: readonly Token[]): boolean {
  let depth = 0;
  for (const token of tokens) {
    if (token.kind === TokenKind.OpenBrace) depth += 1;
    if (token.kind === TokenKind.CloseBrace) depth -= 1;
    if (depth < 0) return false;
  }

  return depth === 0;
}

/** The error for a module whose braces do not pair up, so its text could close its own block or open one that stays open. */
function blockError(name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.interpretTuff,
    echoInput(name),
    `the braces of the module "${echoInput(name)}" do not pair up`,
    "a module is declared as one block, and its text must not close that block or leave one open.",
    "write the module as declarations only, with every brace it opens closed inside its own text.",
  );
}

/** The error for a module that the run reaches after the modules before it have used up the source limit. */
function tooLongError(entry: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TooLong,
    FILES.interpretTuff,
    echoInput(name),
    `the modules reached from "${echoInput(entry)}" hold more than ${MAX_SOURCE_LENGTH} characters, and reach "${echoInput(name)}"`,
    "the modules a run reaches are scanned together, so their total length is limited, as one source is.",
    `make the modules a run reaches hold at most ${MAX_SOURCE_LENGTH} characters in total, such as by reaching fewer of them.`,
  );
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

/** The error for folders that reach each other, so that no order declares each one before the names it reaches. */
function orderError(from: string, to: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ModuleLayout,
    FILES.interpretTuff,
    echoInput(from),
    `the module "${echoInput(from)}" reaches "${echoInput(to)}", and the folders of the two reach each other`,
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

/** The same error, with the module that caused it as its input, so its context names that module and not the text linked around it. */
function relabel(error: InterpretTuffError, name: string): InterpretTuffError {
  return interpretError(error.reason, error.file, echoInput(name), `${error.cause}${error.snippet}`, error.why, error.fix);
}

/** Finds the modules that the entry reaches, each after the modules it reaches. The entry itself is never in the order. */
function reachFrom(entry: string, modules: Readonly<Record<string, string>>): Result<Reach, InterpretTuffError> {
  const names = moduleNames(Object.keys(modules));
  const state = new Map<string, Visit>([[entry, Visit.Open]]);
  const reaches = new Map<string, readonly string[]>();
  const order: string[] = [];
  let total = modules[entry]?.length ?? 0;

  const visit = (name: string, source: string): Result<void, InterpretTuffError> => {
    return tokenize(source).match<Result<void, InterpretTuffError>>(
      (tokens) => {
        if (name !== entry && !isBalanced(tokens)) return err(blockError(name));

        const targets = [...new Set(namesIn(tokens).flatMap((path) => namesReachedBy(path, names)))];
        reaches.set(name, targets);
        for (const target of targets) {
          const status = state.get(target);
          if (status === Visit.Open) return err(cycleError(name, target));
          if (status === undefined) {
            const targetSource = modules[target] ?? "";
            total += targetSource.length;
            if (total > MAX_SOURCE_LENGTH) return err(tooLongError(entry, target));

            state.set(target, Visit.Open);
            const failed = visit(target, targetSource).match(() => undefined, (error) => error);
            if (failed !== undefined) return err(failed);

            state.set(target, Visit.Done);
            order.push(target);
          }
        }

        return ok(undefined);
      },
      (error) => err(name === entry ? error : relabel(error, name)),
    );
  };

  return visit(entry, modules[entry] ?? "").map(() => ({ order, reaches }));
}

/**
 * A path without the leading folders that it shares with the folders of the module that holds it, since a module is declared
 * inside those folders and cannot name them. The last segment is always kept.
 */
function relativePath(path: string, folders: readonly string[]): string {
  const parts = path.split(SEPARATOR);
  const shared = parts.findIndex((part, index) => index >= folders.length || index >= parts.length - 1 || part !== folders[index]);
  const skipped = shared === -1 ? Math.min(folders.length, parts.length - 1) : shared;

  return parts.slice(skipped).join(SEPARATOR);
}

/** The source of a reached module, with each path that reaches a module written relative to the folders the module is in. */
function linkedSource(name: string, source: string, names: ModuleNames): Result<string, InterpretTuffError> {
  const folders = name.split(SEPARATOR).slice(0, -1);
  return tokenize(source).match<Result<string, InterpretTuffError>>(
    (tokens) => {
      const edits = tokens.flatMap((token, index) => (token.kind === TokenKind.Path && !namesLibrary(tokens, index) && namesReachedBy(token.text, names).length > 0 ? [token] : []));

      // A shorter path is padded with spaces, so each later column of the line stays where it was.
      const shorter = (token: PathToken): string => {
        const written = relativePath(token.text, folders);
        return `${" ".repeat(token.text.length - written.length)}${written}`;
      };

      return ok(edits.reduceRight((text, token) => `${text.slice(0, token.index)}${shorter(token)}${text.slice(token.index + token.text.length)}`, source));
    },
    (error) => err(relabel(error, name)),
  );
}

/** The linked source of each reached module, by name. */
function linkedSources(order: readonly string[], modules: Readonly<Record<string, string>>, names: ModuleNames): Result<Record<string, string>, InterpretTuffError> {
  const entries: [string, string][] = [];
  return eachResult(order, (name) => {
    return linkedSource(name, modules[name] ?? "", names).andThen((linked) => {
      entries.push([name, linked]);
      return ok(undefined);
    });
  }).map(() => Object.fromEntries(entries));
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

    level.set(leaf, { kind: MemberKind.Module, name, source: modules[name] ?? "" });
  }

  return ok(root);
}

/**
 * The dependencies between the names of each namespace. Two reached modules that first differ at some segment make an edge
 * between the two names at that segment, in the namespace that holds both. The key of a namespace is its full name, "" at the top.
 */
function siblingEdges(reaches: ReadonlyMap<string, readonly string[]>, entry: string): ReadonlyMap<string, readonly SiblingEdge[]> {
  const edges = new Map<string, SiblingEdge[]>();
  for (const [from, targets] of reaches) {
    if (from === entry) continue;

    for (const to of targets) {
      const fromParts = from.split(SEPARATOR);
      const toParts = to.split(SEPARATOR);
      const depth = fromParts.findIndex((part, index) => index < toParts.length && part !== toParts[index]);
      const fromSegment = fromParts[depth];
      const toSegment = toParts[depth];
      if (depth === -1 || fromSegment === undefined || toSegment === undefined) continue;

      const key = fromParts.slice(0, depth).join(SEPARATOR);
      const list = edges.get(key) ?? [];
      edges.set(key, [...list, { from: fromSegment, to: toSegment, fromName: from, toName: to }]);
    }
  }

  return edges;
}

/** The names of one namespace in an order where each follows the names it depends on, or the pair that makes them cycle. */
function orderSiblings(names: readonly string[], edges: readonly SiblingEdge[]): Result<readonly string[], InterpretTuffError> {
  const state = new Map<string, Visit>();
  const order: string[] = [];

  const visit = (name: string): Result<void, InterpretTuffError> => {
    state.set(name, Visit.Open);
    for (const edge of edges.filter((candidate) => candidate.from === name)) {
      const status = state.get(edge.to);
      if (status === Visit.Open) return err(orderError(edge.fromName, edge.toName));

      const failed = whenResult(status === undefined, () => visit(edge.to)).match(() => undefined, (error) => error);
      if (failed !== undefined) return err(failed);
    }

    state.set(name, Visit.Done);
    order.push(name);

    return ok(undefined);
  };

  return eachResult(names, (name) => {
    return whenResult(state.get(name) === undefined, () => {
      return visit(name).map(() => undefined);
    }).map(() => undefined);
  }).map(() => order);
}

/** The members of a namespace, and of the namespaces in it, in an order where each follows the names it depends on. */
function orderMembers(members: ReadonlyMap<string, Member>, prefix: string, edges: ReadonlyMap<string, readonly SiblingEdge[]>): Result<Map<string, Member>, InterpretTuffError> {
  return orderSiblings([...members.keys()], edges.get(prefix) ?? []).andThen((order) => {
    const ordered = new Map<string, Member>();
    return eachResult(order, (name) => {
      const member = members.get(name);
      if (member === undefined) return ok(undefined);
      if (member.kind === MemberKind.Module) {
        ordered.set(name, member);
        return ok(undefined);
      }

      return orderMembers(member.members, prefix === "" ? name : `${prefix}${SEPARATOR}${name}`, edges).andThen((inner) => {
        ordered.set(name, { kind: MemberKind.Namespace, members: inner });
        return ok(undefined);
      });
    }).map(() => ordered);
  });
}

/** The text of the members of a level. A member of the top level is not out, and a member below it is. */
function render(members: ReadonlyMap<string, Member>, top: boolean): string {
  const prefix = top ? "" : "out ";

  return [...members]
    .map(([name, member]) =>
      member.kind === MemberKind.Module
        ? `${prefix}module ${name} {\n${MODULE_MARK}${member.name}\n${member.source}\nthis\n}`
        : `${prefix}namespace ${name} {\n${render(member.members, false)}\n}`,
    )
    .join("\n");
}

/**
 * The program that a run of the entry module compiles: the namespaces of the reached modules, then the entry's source. A
 * module that no reference reaches is never read. Without a reached module, the program is the entry's source alone.
 */
export function linkSourceModules(entry: string, modules: Readonly<Record<string, string>>): Result<EntrySource, InterpretTuffError> {
  if (!Object.hasOwn(modules, entry)) return err(unknownEntryError(entry));

  const written = modules[entry] ?? "";
  // An entry too long to link is returned as it is, so the front end reports its length as it does for one source.
  if (written.length > MAX_SOURCE_LENGTH) return ok({ source: written, exports: [] });

  return entryExports(entry, written).andThen(({ source, exports }) => linkEntry(entry, source, modules).map((program) => ({ source: program, exports })));
}

/** The linked program of the modules that the entry reaches, followed by the entry's source. */
function linkEntry(entry: string, entrySource: string, modules: Readonly<Record<string, string>>): Result<string, InterpretTuffError> {
  return reachFrom(entry, modules).andThen((reached) => linkedSources(reached.order, modules, moduleNames(Object.keys(modules))).andThen((sources) => treeOf(reached.order, sources).andThen((tree) => orderMembers(tree, "", siblingEdges(reached.reaches, entry)).andThen((ordered) => {
    const namespaces = render(ordered, true);

    return ok(namespaces === "" ? entrySource : `${namespaces}\n${MODULE_MARK}${entry}\n${entrySource}`);
  }))));
}
