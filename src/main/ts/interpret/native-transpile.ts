// Reads the TypeScript of a native library: the CommonJS script that runs it, and the interfaces that a program may import as
// types. Only this module imports the TypeScript compiler.
import ts from "typescript";
import { echoInput, thrownText, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { TypeKind, type StructType, type TypeExpr } from "../core/syntax/base/ast.ts";
import { MAX_NESTING } from "../core/syntax/base/nesting.ts";
import { RESERVED } from "../core/syntax/base/parse-base.ts";
import { NUMBER_SUFFIXES, TokenKind, tokenize } from "../core/syntax/base/tokenize.ts";
import { FnMode, TEXT_NAME } from "../core/syntax/nodes/ast-kinds.ts";
import { instantiate } from "../core/syntax/types/instantiate.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { NativeType, NativeTypes } from "./native-types.ts";
import { failure, nativeFix, nativeWhy } from "./native-libraries.ts";

export function transpileNative(library: string, source: string): Result<string, InterpretTuffError> {
  const transpiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  const problem = transpiled.diagnostics?.[0];
  if (problem === undefined) return ok(transpiled.outputText);

  return err(failure(library, `the native library "${echoInput(library)}" does not parse: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`, nativeWhy, nativeFix(library)));
}

const TYPE_WHY = "an imported interface becomes a struct, whose fields must be types that Tuff reads the same way: a type parameter, boolean, the literal type true or false, another exported interface of the library, or a function type of these.";

/** The names that Tuff reads as its own types, so no struct or type parameter can take them. */
const BUILT_IN: ReadonlySet<string> = new Set([...NUMBER_SUFFIXES, "Bool", "Char", "Void", TEXT_NAME]);

/** A part of an interface that no struct can hold. */
function refusal(library: string, name: string, part: string): InterpretTuffError {
  const cause = `the interface "${echoInput(name)}" of the native library "${echoInput(library)}" cannot be a Tuff type: ${part}`;
  return failure(library, cause, TYPE_WHY, `change the interface, or declare a struct for "${echoInput(name)}" in Tuff instead of importing it.`);
}

/** Whether Tuff reads the text as one plain name that a declaration may use. */
function isName(text: string): boolean {
  const tokens = tokenize(text);
  return tokens.match(([first]) => first?.kind === TokenKind.Identifier && first.text === text && !RESERVED.has(text), () => false);
}

/** A type of a field, built once the structs that it names are. */
type Built = (structs: ReadonlyMap<string, StructType>) => TypeExpr;

/**
 * What converting the types of one interface reads: its type parameters and the number of parameters of each interface of its
 * library. It notes the interfaces used, and the first reason a type is refused other than having no Tuff form.
 */
interface TypeScope {
  readonly params: ReadonlySet<string>;
  readonly arities: ReadonlyMap<string, number>;
  readonly uses: Set<string>;
  tooDeep: boolean;
}

/** The Tuff type that stands for a TypeScript type, or undefined when there is none. */
function tuffType(node: ts.TypeNode, scope: TypeScope, depth: number): Built | undefined {
  if (depth > MAX_NESTING) {
    scope.tooDeep = true;
    return undefined;
  }

  if (node.kind === ts.SyntaxKind.BooleanKeyword) return () => ({ kind: TypeKind.Bool });
  if (ts.isParenthesizedTypeNode(node)) return tuffType(node.type, scope, depth + 1);
  if (ts.isFunctionTypeNode(node)) return fnType(node, scope, depth + 1);
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;

  const name = node.typeName.text;
  const given = node.typeArguments ?? [];
  if (scope.params.has(name)) return given.length === 0 ? () => ({ kind: TypeKind.Param, name }) : undefined;
  if (scope.arities.get(name) !== given.length) return undefined;

  const args = allTypes(given.map((arg) => tuffType(arg, scope, depth + 1)));
  if (args === undefined) return undefined;

  scope.uses.add(name);
  return (structs) => {
    const struct = structs.get(name);
    // Every interface that is used is built before the one that uses it.
    if (struct === undefined) return { kind: TypeKind.Void };

    return args.length === 0 ? struct : instantiate(struct, args.map((arg) => arg(structs)));
  };
}

/** The types, or undefined when one of them is missing. */
function allTypes(types: readonly (Built | undefined)[]): readonly Built[] | undefined {
  const found = types.filter((type) => type !== undefined);
  return found.length === types.length ? found : undefined;
}

function fnType(node: ts.FunctionTypeNode, scope: TypeScope, depth: number): Built | undefined {
  if (node.typeParameters !== undefined) return undefined;

  const params = allTypes(node.parameters.map((param) => (param.type === undefined || param.questionToken !== undefined || param.dotDotDotToken !== undefined ? undefined : tuffType(param.type, scope, depth))));
  const result: Built | undefined = node.type.kind === ts.SyntaxKind.VoidKeyword ? () => ({ kind: TypeKind.Void }) : tuffType(node.type, scope, depth);
  if (params === undefined || result === undefined) return undefined;

  return (structs) => ({ kind: TypeKind.Fn, mode: FnMode.FnOnce, params: params.map((param) => param(structs)), result: result(structs) });
}

/** A field of an interface, built once the structs that it names are. */
interface BuiltField {
  readonly name: string;
  readonly type: Built;
  /** The one value of a field whose type is true or false. */
  readonly must?: boolean;
}

/** The value of the type true or false, or undefined when the type is another. */
function booleanLiteral(node: ts.TypeNode): boolean | undefined {
  // A loop, since parentheses may nest deeply.
  let type = node;
  while (ts.isParenthesizedTypeNode(type)) type = type.type;

  if (!ts.isLiteralTypeNode(type)) return undefined;
  if (type.literal.kind === ts.SyntaxKind.TrueKeyword) return true;

  return type.literal.kind === ts.SyntaxKind.FalseKeyword ? false : undefined;
}

/** The fields that stand for the members of an interface, or the part of one that none stands for. */
function fieldsOf(node: ts.InterfaceDeclaration, scope: TypeScope): Result<readonly BuiltField[], string> {
  const fields: BuiltField[] = [];
  for (const member of node.members) {
    if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name)) return err("a member of it is not a plain field, such as a method or an index signature");

    const name = member.name.text;
    if (!isName(name)) return err(`its field "${echoInput(name)}" has a name that Tuff cannot use`);
    if (fields.some((field) => field.name === name)) return err(`its field "${echoInput(name)}" is declared more than once`);
    if (member.questionToken !== undefined) return err(`its field "${echoInput(name)}" is optional`);

    const must = member.type === undefined ? undefined : booleanLiteral(member.type);
    if (must !== undefined) {
      fields.push({ name, type: () => ({ kind: TypeKind.Bool }), must });
      continue;
    }

    const type = member.type === undefined ? undefined : tuffType(member.type, scope, 0);
    if (scope.tooDeep) return err(`the type of its field "${echoInput(name)}" nests more than ${MAX_NESTING} levels deep`);
    if (type === undefined) return err(`its field "${echoInput(name)}" has a type with no Tuff form`);

    fields.push({ name, type });
  }

  return ok(fields);
}

/** What an interface says of itself, before its fields are read. */
function headProblem(node: ts.InterfaceDeclaration, declarations: number): string | undefined {
  if (declarations > 1) return "it is declared more than once, which TypeScript merges and a struct does not";
  if (node.heritageClauses !== undefined) return "it extends another type";

  const params = node.typeParameters ?? [];
  if (params.some((param) => param.constraint !== undefined || param.default !== undefined)) return "a type parameter of it has a constraint or a default";

  const taken = [node.name.text, ...params.map((param) => param.name.text)].find((name) => !isName(name) || BUILT_IN.has(name));
  return taken === undefined ? undefined : `it uses the name "${echoInput(taken)}", which Tuff cannot declare`;
}

/** The type that stands for an interface, or why none does. */
function typeOf(library: string, node: ts.InterfaceDeclaration, declarations: number, arities: ReadonlyMap<string, number>): Result<NativeType, InterpretTuffError> {
  const name = node.name.text;
  const refused = (part: string): InterpretTuffError => refusal(library, name, part);
  const problem = headProblem(node, declarations);
  if (problem !== undefined) return err(refused(problem));

  const params = node.typeParameters?.map((param) => param.name.text) ?? [];
  const scope: TypeScope = { params: new Set(params), arities, uses: new Set(), tooDeep: false };
  const fields = fieldsOf(node, scope);
  return fields.match<Result<NativeType, InterpretTuffError>>(
    (fieldsValue) => ok({ params, uses: [...scope.uses], refused, fields: (structs) => fieldsValue.map((field) => ({ name: field.name, type: field.type(structs), mutable: false, must: field.must })) }),
    (error) => err(refused(error)),
  );
}

/**
 * The exported interfaces of a library. A library that does not parse gives what was read, and running it reports the error.
 * TypeScript's own parser calls itself for each level of nesting, so a deep library can overflow the stack inside it.
 */
export function interfacesOf(library: string, source: string): Result<NativeTypes, InterpretTuffError> {
  let file: ts.SourceFile;
  try {
    file = ts.createSourceFile(`${library}.ts`, source, ts.ScriptTarget.ES2022);
  } catch (thrown) {
    const cause = `the native library "${echoInput(library)}" could not be read for its types, since it may nest too deeply: ${thrownText(thrown)}`;
    return err(failure(library, cause, TYPE_WHY, "nest the types of the library less deeply."));
  }

  const declared = file.statements.filter(ts.isInterfaceDeclaration);
  const exported = declared.filter((node) => node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true);
  const arities = new Map(exported.map((node) => [node.name.text, node.typeParameters?.length ?? 0]));
  const count = (name: string): number => declared.filter((node) => node.name.text === name).length;
  return ok(new Map(exported.map((node) => [node.name.text, typeOf(library, node, count(node.name.text), arities)])));
}
