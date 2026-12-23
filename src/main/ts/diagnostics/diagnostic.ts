/** Why interpretTuff failed. Each member's value is the reason's name. */
export enum InterpretTuffReason {
  UnknownCharacter = "unknown-character",
  MalformedExpression = "malformed-expression",
  TooLong = "too-long",
  TooDeep = "too-deep",
  TooLarge = "too-large",
  Overflow = "overflow",
  DivisionByZero = "division-by-zero",
  UnknownIdentifier = "unknown-identifier",
  UnknownModule = "unknown-module",
  ModuleCycle = "module-cycle",
  ModuleLayout = "module-layout",
  ImmutableAssignment = "immutable-assignment",
  ReferenceMisuse = "reference-misuse",
  TypeMismatch = "type-mismatch",
  LoopLimit = "loop-limit",
  IndexOutOfRange = "index-out-of-range",
  UseAfterMove = "use-after-move",
  MoveRejected = "move-rejected",
  HostFailure = "host-failure",
  BackendMismatch = "backend-mismatch",
  FileFailure = "file-failure",
  InternalError = "internal-error",
}

/** Characters of the input echoed into a diagnostic before it is cut off with "...". */
const MAX_ECHO_LENGTH = 16;

/** Shortens source text so a diagnostic stays bounded. */
export function echoInput(source: string): string {
  return source.length > MAX_ECHO_LENGTH
    ? `${source.slice(0, MAX_ECHO_LENGTH)}...`
    : source;
}

/** The text of a thrown value, cut as every echoed text is. A thrown value may itself throw when it is read. */
export function thrownText(thrown: unknown): string {
  try {
    return echoInput(String(thrown instanceof Error ? thrown.message : thrown));
  } catch {
    return "a value with no text";
  }
}

/**
 * The failure value returned by interpretTuff. The message states what failed,
 * where (the file and the echoed input), why, and how to fix it. The caller
 * passes an input that is already truncated, so the message stays bounded.
 */
export interface InterpretTuffError {
  readonly reason: InterpretTuffReason;
  readonly file: string;
  readonly input: string;
  readonly cause: string;
  readonly why: string;
  readonly fix: string;
  readonly message: string;
}

/**
 * Builds an InterpretTuffError from its parts. cause says what failed, why says
 * what made it fail, and fix says how to correct it. The message joins them. Each
 * why and fix is a sentence that ends with its own period.
 */
export function interpretError(
  reason: InterpretTuffReason,
  file: string,
  input: string,
  cause: string,
  why: string,
  fix: string,
): InterpretTuffError {
  // The parser reads each "_" value under a name no source can write, such as "_@5". A message writes it as it was written.
  const written = (text: string): string => text.replace(/_@\d+/g, "_");
  cause = written(cause);
  why = written(why);
  fix = written(fix);
  return {
    reason,
    file,
    input,
    cause,
    why,
    fix,
    message: `interpretTuff failed in ${file} on input ${JSON.stringify(input)}. Cause: ${cause}. Why: ${why} Fix: ${fix}`,
  };
}

/** The source file of each stage. */
export interface StageFiles {
  readonly interpretTuff: string;
  readonly tokenize: string;
  readonly parse: string;
  readonly evaluate: string;
  readonly operate: string;
  readonly scope: string;
  readonly check: string;
  readonly moves: string;
  readonly host: string;
  readonly nesting: string;
  readonly cli: string;
  readonly emitted: string;
}

/** The source file of each stage. Every diagnostic names the stage that produced it. */
export const FILES: StageFiles = {
  interpretTuff: "src/main/ts/interpret/interpret-tuff.ts",
  tokenize: "src/main/ts/interpret/syntax/tokenize.ts",
  parse: "src/main/ts/interpret/syntax/parse.ts",
  evaluate: "src/main/ts/interpret/semantics/evaluate.ts",
  operate: "src/main/ts/interpret/semantics/types/operate.ts",
  scope: "src/main/ts/interpret/semantics/scope.ts",
  check: "src/main/ts/interpret/semantics/checking/check.ts",
  moves: "src/main/ts/interpret/semantics/borrow/moves.ts",
  host: "src/main/ts/interpret/semantics/calls/host/host.ts",
  nesting: "src/main/ts/interpret/syntax/nesting.ts",
  cli: "src/main/ts/cli/tuffc.ts",
  emitted: "src/main/ts/interpret/emitted.ts",
};
