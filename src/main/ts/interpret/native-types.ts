// Gives a program the types that it imports from native libraries. An imported interface is written into the program as the
// struct with the same fields, so every later stage reads it as a struct that the program declares.
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import { TokenKind, tokenize, type Token } from "../core/syntax/base/tokenize.ts";
import type { Natives } from "./native-libraries.ts";

/** An interface of a library, as the Tuff struct that stands for it. */
export interface NativeType {
  readonly declaration: string;
  /** The other interfaces that its fields name, which must be declared before it. */
  readonly uses: readonly string[];
}

/** The exported interfaces of a library by name, each as a struct or as why it cannot be one. */
export type NativeTypes = ReadonlyMap<string, Result<NativeType, InterpretTuffError>>;

/** Reads the exported interfaces of a library. Passed in, so this module does not import the TypeScript compiler. */
export type TypesOf = (library: string, text: string) => NativeTypes;

/** One "extern NAME" of an import. */
interface Imported {
  readonly name: string;
}

/** An import "let { extern NAME, ... } = extern LIBRARY ;", which takes the text from start up to end. */
interface Import {
  readonly start: number;
  readonly end: number;
  readonly names: readonly Imported[];
  readonly library: string;
}

function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === TokenKind.Identifier && token.text === text;
}

/** The import whose "let" is at pos, or undefined when the tokens there are none. The parser reports a malformed one. */
function importAt(tokens: readonly Token[], pos: number): Import | undefined {
  const first = tokens[pos];
  if (first === undefined || !isWord(first, "let") || tokens[pos + 1]?.kind !== TokenKind.OpenBrace) return undefined;

  const names: Imported[] = [];
  let at = pos + 2;
  for (;;) {
    const name = tokens[at + 1];
    if (!isWord(tokens[at], "extern") || name?.kind !== TokenKind.Identifier) return undefined;

    names.push({ name: name.text });

    if (tokens[at + 2]?.kind !== TokenKind.Comma) break;

    at += 3;
  }

  const [close, equals, extern, library, semicolon] = tokens.slice(at + 2, at + 7);
  if (close?.kind !== TokenKind.CloseBrace || equals?.kind !== TokenKind.Equals || !isWord(extern, "extern")) return undefined;
  if (library?.kind !== TokenKind.Identifier || semicolon?.kind !== TokenKind.Semicolon) return undefined;

  return { start: first.index, end: semicolon.index + 1, names, library: library.text };
}

/** The structs of the imported types, each after the ones its fields name. */
function declarations(names: readonly string[], types: NativeTypes): Result<readonly string[], InterpretTuffError> {
  const written = new Map<string, string>();
  const open = new Set<string>();
  const write = (name: string): InterpretTuffError | undefined => {
    const type = types.get(name);
    // A struct that names one already being written is left for the parser, which refuses the order.
    if (type === undefined || written.has(name) || open.has(name)) return undefined;
    if (!type.ok) return type.error;

    open.add(name);
    for (const used of type.value.uses.filter((other) => names.includes(other))) {
      const failed = write(used);
      if (failed !== undefined) return failed;
    }

    written.set(name, type.value.declaration);

    return undefined;
  };

  for (const name of names) {
    const failed = write(name);
    if (failed !== undefined) return err(failed);
  }

  return ok([...written.values()]);
}

/** The text that stands for an import: the structs of its types, and an import of what is left, which is its functions. */
function rewritten(found: Import, types: NativeTypes): Result<string, InterpretTuffError> {
  const names = found.names.map(({ name }) => name);
  const structs = declarations(names.filter((name) => types.has(name)), types);
  if (!structs.ok) return structs;

  const functions = names.filter((name) => !types.has(name)).map((name) => `extern ${name}`);
  const rest = functions.length === 0 ? [] : [`let { ${functions.join(", ")} } = extern ${found.library};`];

  return ok([...structs.value, ...rest].join(" "));
}

/**
 * The program with each import of an interface replaced by its struct. A library is read, not run. An import of a library that
 * is not given is left as it is, for the run to report.
 */
export function importTypes(source: string, natives: Natives, typesOf: TypesOf): Result<string, InterpretTuffError> {
  const tokens = tokenize(source);
  // A source that does not tokenize is reported by the front end.
  if (!tokens.ok) return ok(source);

  const read = new Map<string, NativeTypes>();
  let result = "";
  let copied = 0;
  for (const [pos] of tokens.value.entries()) {
    const found = importAt(tokens.value, pos);
    const text = found === undefined || !Object.hasOwn(natives, found.library) ? undefined : natives[found.library];
    if (found === undefined || text === undefined) continue;

    const types = read.get(found.library) ?? typesOf(found.library, text);
    read.set(found.library, types);
    if (!found.names.some(({ name }) => types.has(name))) continue;

    const written = rewritten(found, types);
    if (!written.ok) return written;

    result += source.slice(copied, found.start) + written.value;
    copied = found.end;
  }

  return ok(result + source.slice(copied));
}
