import { InterpretTuffError } from "../diagnostics/interpret-tuff-error.ts";

const SOURCE_FILE = "src/interpret/interpret-tuff.ts";

/** Longest source text accepted, in characters. Longer input is rejected before it is scanned. */
export const MAX_SOURCE_LENGTH = 1024;

/** Characters of the input echoed into a diagnostic before it is cut off with "...". */
const MAX_ECHO_LENGTH = 16;

function echo(source: string): string {
  return source.length > MAX_ECHO_LENGTH
    ? `${source.slice(0, MAX_ECHO_LENGTH)}...`
    : source;
}

function notDecimal(source: string, cause: string): InterpretTuffError {
  return new InterpretTuffError(
    "not-decimal-integer",
    SOURCE_FILE,
    echo(source),
    cause,
    `pass a non-empty string of digits 0-9, such as "1".`,
  );
}

export function interpretTuff(tuffSourceCode: string): number {
  if (tuffSourceCode.length > MAX_SOURCE_LENGTH) {
    throw new InterpretTuffError(
      "too-long",
      SOURCE_FILE,
      echo(tuffSourceCode),
      `input is ${tuffSourceCode.length} characters, limit is ${MAX_SOURCE_LENGTH}`,
      `use at most ${MAX_SOURCE_LENGTH} characters.`,
    );
  }
  if (tuffSourceCode.length === 0) {
    throw notDecimal(tuffSourceCode, "input is empty");
  }
  const badIndex = tuffSourceCode.search(/[^0-9]/);
  if (badIndex !== -1) {
    const bad = tuffSourceCode.charAt(badIndex);
    throw notDecimal(
      tuffSourceCode,
      `found ${JSON.stringify(bad)} at index ${badIndex}, which is not a digit`,
    );
  }
  const value = Number(tuffSourceCode);
  if (!Number.isSafeInteger(value)) {
    throw new InterpretTuffError(
      "too-large",
      SOURCE_FILE,
      echo(tuffSourceCode),
      `value is larger than Number.MAX_SAFE_INTEGER (${Number.MAX_SAFE_INTEGER})`,
      `use an integer of at most ${Number.MAX_SAFE_INTEGER}.`,
    );
  }
  return value;
}
