export type InterpretTuffReason =
  "not-decimal-integer" | "too-long" | "too-large" | "division-by-zero";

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
