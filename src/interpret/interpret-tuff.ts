import { InterpretTuffError } from "../diagnostics/interpret-tuff-error.ts";

const SOURCE_FILE = "src/interpret/interpret-tuff.ts";

/** Longest source text accepted, in characters. Longer input is rejected before it is scanned. */
export const MAX_SOURCE_LENGTH = 1024;

/** Characters of the input echoed into a diagnostic before it is cut off with "...". */
const MAX_ECHO_LENGTH = 16;

const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

type Operator = "+" | "-" | "*" | "/";

type Token =
  | { kind: "number"; text: string; index: number }
  | { kind: "operator"; op: Operator; index: number };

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
    `use digits 0-9 joined by + - * /, such as "1 + 2".`,
  );
}

function isDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

function isOperator(c: string): c is Operator {
  return c === "+" || c === "-" || c === "*" || c === "/";
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const c = source.charAt(i);
    if (c === " " || c === "\t") {
      i++;
    } else if (isDigit(c)) {
      const start = i;
      while (i < source.length && isDigit(source.charAt(i))) i++;
      tokens.push({
        kind: "number",
        text: source.slice(start, i),
        index: start,
      });
    } else if (isOperator(c)) {
      tokens.push({ kind: "operator", op: c, index: i });
      i++;
    } else {
      throw notDecimal(
        source,
        `found ${JSON.stringify(c)} at index ${i}, which is not a digit, operator, or space`,
      );
    }
  }
  return tokens;
}

function checked(value: bigint, source: string): bigint {
  if (value > MAX_SAFE || value < -MAX_SAFE) {
    throw new InterpretTuffError(
      "too-large",
      SOURCE_FILE,
      echo(source),
      `result ${value} is outside the safe integer range of ±${Number.MAX_SAFE_INTEGER}`,
      `keep every intermediate result within ±${Number.MAX_SAFE_INTEGER}.`,
    );
  }
  return value;
}

/** Evaluates tokens with normal precedence: * and / bind tighter than + and -. Division truncates toward zero. */
function evaluate(source: string, tokens: Token[]): bigint {
  let pos = 0;

  const expectNumber = (): bigint => {
    const token = tokens[pos];
    if (token === undefined) {
      throw notDecimal(
        source,
        `input ends at index ${source.length}, where a number is required`,
      );
    }
    if (token.kind === "operator") {
      throw notDecimal(
        source,
        `found ${JSON.stringify(source.charAt(token.index))} at index ${token.index}, where a number is required`,
      );
    }
    pos++;
    return checked(BigInt(token.text), source);
  };

  const parseTerm = (): bigint => {
    let result = expectNumber();
    let token = tokens[pos];
    while (
      token?.kind === "operator" &&
      (token.op === "*" || token.op === "/")
    ) {
      pos++;
      const right = expectNumber();
      if (token.op === "*") {
        result = checked(result * right, source);
      } else {
        if (right === 0n) {
          throw new InterpretTuffError(
            "division-by-zero",
            SOURCE_FILE,
            echo(source),
            "the divisor after / is 0",
            "use a non-zero divisor.",
          );
        }
        result = checked(result / right, source);
      }
      token = tokens[pos];
    }
    return result;
  };

  let result = parseTerm();
  let token = tokens[pos];
  while (token?.kind === "operator" && (token.op === "+" || token.op === "-")) {
    pos++;
    const right = parseTerm();
    result = checked(
      token.op === "+" ? result + right : result - right,
      source,
    );
    token = tokens[pos];
  }
  return result;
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
  return Number(evaluate(tuffSourceCode, tokenize(tuffSourceCode)));
}
