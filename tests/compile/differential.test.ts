// Generates programs of the compiled constructs from a fixed seed, and runs each through both sides. A new stage of the
// compiler adds its constructs here.
import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../src/interpret/interpret-tuff.ts";
import { compile } from "../../src/interpret/compile/compile.ts";
import { InterpretTuffReason } from "../../src/diagnostics/diagnostic.ts";
import { check } from "../../src/interpret/semantics/checking/check.ts";
import { argsKind } from "../../src/interpret/semantics/types/kinds.ts";
import { parse } from "../../src/interpret/syntax/parse.ts";
import { tokenize } from "../../src/interpret/syntax/tokenize.ts";

const PROGRAMS = 3000;

enum Num {
  I32 = "I32",
  U8 = "U8",
  USize = "USize",
}

interface Variable {
  readonly name: string;
  readonly type: Num;
  readonly mutable: boolean;
}

interface Fn {
  readonly name: string;
  readonly params: readonly Num[];
  readonly result: Num;
}

interface Generator {
  state: number;
  names: number;
}

interface Visible {
  readonly variables: Variable[];
  readonly fns: Fn[];
  /** The result type of the fn being written, where a return may appear. */
  readonly returns?: Num;
}

function pick(gen: Generator, count: number): number {
  gen.state = (gen.state * 48271) % 2147483647;
  return gen.state % count;
}

function numType(gen: Generator): Num {
  return [Num.I32, Num.I32, Num.U8, Num.USize][pick(gen, 4)] ?? Num.I32;
}

function fresh(gen: Generator, prefix: string): string {
  gen.names += 1;
  return `${prefix}${gen.names}`;
}

function inner(visible: Visible): Visible {
  return { ...visible, variables: [...visible.variables], fns: [...visible.fns] };
}

function leaf(gen: Generator, visible: Visible, type: Num): string {
  const variables = visible.variables.filter((variable) => variable.type === type);
  const variable = variables[pick(gen, variables.length + 1)];
  if (variable !== undefined) return variable.name;
  if (type === Num.USize && pick(gen, 2) === 0) return "args.length";

  return `${pick(gen, 9) + 1}${type}`;
}

function expression(gen: Generator, visible: Visible, type: Num, depth: number): string {
  if (depth <= 0) return leaf(gen, visible, type);

  const choice = pick(gen, 8);
  if (choice <= 1) return `(${expression(gen, visible, type, depth - 1)} ${["+", "+", "*", "-", "/"][pick(gen, 5)]} ${leaf(gen, visible, type)})`;
  if (choice === 2) return `(if (${condition(gen, visible, depth - 1)}) ${expression(gen, visible, type, depth - 1)} else ${expression(gen, visible, type, depth - 1)})`;
  if (choice === 3) {
    const fns = visible.fns.filter((fn) => fn.result === type);
    const fn = fns[pick(gen, fns.length + 1)];
    if (fn !== undefined) return `${fn.name}(${fn.params.map((param) => expression(gen, visible, param, depth - 1)).join(", ")})`;
  }

  return leaf(gen, visible, type);
}

function condition(gen: Generator, visible: Visible, depth: number): string {
  const choice = pick(gen, 6);
  if (depth > 0 && choice === 0) return `(${condition(gen, visible, depth - 1)} && ${condition(gen, visible, depth - 1)})`;
  if (depth > 0 && choice === 1) return `(${condition(gen, visible, depth - 1)} || !(${condition(gen, visible, depth - 1)}))`;

  const type = numType(gen);
  return `${expression(gen, visible, type, depth - 1)} ${["==", "!=", "<", ">", "<=", ">="][pick(gen, 6)]} ${expression(gen, visible, type, depth - 1)}`;
}

function letStatement(gen: Generator, visible: Visible, depth: number): string {
  const type = numType(gen);
  const name = fresh(gen, "v");
  const mutable = pick(gen, 2) === 0;
  const value = expression(gen, visible, type, depth);
  visible.variables.push({ name, type, mutable });
  return `let ${mutable ? "mut " : ""}${name} = ${value};`;
}

function statement(gen: Generator, visible: Visible, depth: number): string {
  const choice = depth > 0 ? pick(gen, 6) : 0;
  if (choice === 1) {
    const targets = visible.variables.filter((variable) => variable.mutable);
    const target = targets[pick(gen, targets.length + 1)];
    if (target !== undefined) return `${target.name} = ${expression(gen, visible, target.type, depth - 1)};`;
  }
  if (choice === 2) return `if (${condition(gen, visible, depth - 1)}) { ${statement(gen, inner(visible), depth - 1)} } else { ${statement(gen, inner(visible), depth - 1)} }`;
  if (choice === 3) {
    // The counter is not among the variables, so no statement of the body assigns it.
    const counter = fresh(gen, "c");
    return `let mut ${counter} = 0I32; while (${counter} < ${pick(gen, 4)}I32) { ${statement(gen, inner(visible), depth - 1)} ${counter} = ${counter} + 1I32; }`;
  }
  if (choice === 4 && visible.returns !== undefined) return `if (${condition(gen, visible, depth - 1)}) { return ${expression(gen, visible, visible.returns, depth - 1)}; }`;

  return letStatement(gen, visible, depth);
}

function fnStatement(gen: Generator, visible: Visible): string {
  const name = fresh(gen, "f");
  const result = numType(gen);
  const params = Array.from({ length: pick(gen, 3) }, () => ({ name: fresh(gen, "p"), type: numType(gen), mutable: false }));
  const body: Visible = { variables: [...visible.variables, ...params], fns: [...visible.fns], returns: result };
  const statements = Array.from({ length: pick(gen, 3) }, () => statement(gen, body, 2)).join(" ");
  const text = `fn ${name}(${params.map((param) => `${param.name} : ${param.type}`).join(", ")}) : ${result} => { ${statements} ${expression(gen, body, result, 2)} }`;
  visible.fns.push({ name, params: params.map((param) => param.type), result });
  return text;
}

function program(gen: Generator): string {
  const visible: Visible = { variables: [], fns: [] };
  const lines = Array.from({ length: pick(gen, 5) + 1 }, () => (pick(gen, 4) === 0 ? fnStatement(gen, visible) : statement(gen, visible, 2)));
  return `${lines.join(" ")} ${expression(gen, visible, numType(gen), 2)}`;
}

/** Whether the compiler declines a program that the front end accepts. */
function declined(source: string): boolean {
  const tokens = tokenize(source);
  if (!tokens.ok) return false;

  const tree = parse(source, tokens.value);
  if (!tree.ok || !check(source, tree.value, new Map([["args", argsKind()]])).ok) return false;

  return compile(source, tree.value) === undefined;
}

test("the interpreter and the compiler agree on generated programs", () => {
  const gen: Generator = { state: 1234, names: 0 };
  const failures: string[] = [];
  let ran = 0;
  for (let index = 0; index < PROGRAMS; index += 1) {
    const source = program(gen);
    const result = interpretAndCompileTuff(source, {}, ["a", "b"]);
    if (result.ok) ran += 1;

    const mismatched = !result.ok && result.error.reason === InterpretTuffReason.BackendMismatch;
    if (mismatched || declined(source)) failures.push(source);
  }

  expect(failures.slice(0, 3)).toEqual([]);
  // Most programs run to a value, so the test cannot pass on rejected programs alone.
  expect(ran / PROGRAMS).toBeGreaterThan(0.5);
});
