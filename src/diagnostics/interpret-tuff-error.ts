export type InterpretTuffReason =
  | "unknown-character"
  | "malformed-expression"
  | "too-long"
  | "too-large"
  | "division-by-zero"
  | "unknown-identifier"
  | "immutable-assignment";

/** Characters of the input echoed into a diagnostic before it is cut off with "...". */
const MAX_ECHO_LENGTH = 16;

/** Shortens source text so a diagnostic stays bounded. */
export function echoInput(source: string): string {
  return source.length > MAX_ECHO_LENGTH
    ? `${source.slice(0, MAX_ECHO_LENGTH)}...`
    : source;
}

/**
 * Thrown by interpretTuff. The message states what failed, where (the file
 * and the echoed input), why, and how to fix it. The caller passes an input
 * that is already truncated, so the message stays bounded.
 */
export class InterpretTuffError extends Error {
  readonly reason: InterpretTuffReason;
  readonly file: string;
  readonly input: string;

  constructor(
    reason: InterpretTuffReason,
    file: string,
    input: string,
    cause: string,
    fix: string,
  ) {
    super(
      `interpretTuff failed in ${file} on input ${JSON.stringify(input)}. Cause: ${cause}. Fix: ${fix}`,
    );
    this.name = "InterpretTuffError";
    this.reason = reason;
    this.file = file;
    this.input = input;
  }
}
