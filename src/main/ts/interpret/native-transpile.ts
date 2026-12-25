// Reads the TypeScript of a native library: the CommonJS script that runs it, and the interfaces that a program may import as
// types. Only this module imports the TypeScript compiler.
import ts from "typescript";
import { echoInput, type InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../core/diagnostics/result.ts";
import type { NativeType, NativeTypes } from "./native-types.ts";
import { failure, nativeFix, nativeWhy } from "./native-libraries.ts";

export function transpileNative(library: string, source: string): Result<string, InterpretTuffError> {
  const transpiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
  const problem = transpiled.diagnostics?.[0];
  if (problem === undefined) return ok(transpiled.outputText);

  return err(failure(library, `the native library "${echoInput(library)}" does not parse: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`, nativeWhy, nativeFix(library)));
}

const TYPE_WHY = "an imported interface becomes a struct, whose fields must be types that Tuff reads the same way: a type parameter, boolean, another exported interface of the library, or a function type of these.";

/** A part of an interface that no struct can hold. */
function refusal(library: string, name: string, part: string): InterpretTuffError {
  const cause = `the interface "${echoInput(name)}" of the native library "${echoInput(library)}" cannot be a Tuff type: ${part}`;
  return failure(library, cause, TYPE_WHY, `change the interface, or declare a struct for "${echoInput(name)}" in Tuff instead of importing it.`);
}

/** What converting the types of one interface reads: its type parameters and the interfaces of its library, and notes uses. */
interface TypeScope {
  readonly params: ReadonlySet<string>;
  readonly interfaces: ReadonlySet<string>;
  readonly uses: Set<string>;
}

/** The Tuff type that stands for a TypeScript type, or undefined when there is none. */
function tuffType(node: ts.TypeNode, scope: TypeScope): string | undefined {
  if (node.kind === ts.SyntaxKind.BooleanKeyword) return "Bool";
  if (ts.isParenthesizedTypeNode(node)) return tuffType(node.type, scope);
  if (ts.isFunctionTypeNode(node)) return fnType(node, scope);
  if (!ts.isTypeReferenceNode(node) || !ts.isIdentifier(node.typeName)) return undefined;

  const name = node.typeName.text;
  const args = node.typeArguments?.map((arg) => tuffType(arg, scope)) ?? [];
  if (args.includes(undefined) || !(scope.params.has(name) || scope.interfaces.has(name))) return undefined;
  if (scope.interfaces.has(name)) scope.uses.add(name);

  return args.length === 0 ? name : `${name}<${args.join(", ")}>`;
}

function fnType(node: ts.FunctionTypeNode, scope: TypeScope): string | undefined {
  if (node.typeParameters !== undefined) return undefined;

  const params = node.parameters.map((param) => (param.type === undefined || param.questionToken !== undefined || param.dotDotDotToken !== undefined ? undefined : tuffType(param.type, scope)));
  const result = node.type.kind === ts.SyntaxKind.VoidKeyword ? "Void" : tuffType(node.type, scope);
  return result === undefined || params.includes(undefined) ? undefined : `(${params.join(", ")}) => ${result}`;
}

/** The struct that stands for an interface, or why none does. */
function structOf(library: string, node: ts.InterfaceDeclaration, interfaces: ReadonlySet<string>): Result<NativeType, InterpretTuffError> {
  const name = node.name.text;
  if (node.heritageClauses !== undefined) return err(refusal(library, name, "it extends another type"));
  if (node.typeParameters?.some((param) => param.constraint !== undefined || param.default !== undefined) === true) {
    return err(refusal(library, name, "a type parameter of it has a constraint or a default"));
  }

  const params = node.typeParameters?.map((param) => param.name.text) ?? [];
  const scope: TypeScope = { params: new Set(params), interfaces, uses: new Set() };
  const fields: string[] = [];
  for (const member of node.members) {
    if (!ts.isPropertySignature(member) || !ts.isIdentifier(member.name)) return err(refusal(library, name, "a member of it is not a plain field, such as a method or an index signature"));

    const field = member.name.text;
    if (member.questionToken !== undefined) return err(refusal(library, name, `its field "${echoInput(field)}" is optional`));

    const type = member.type === undefined ? undefined : tuffType(member.type, scope);
    if (type === undefined) return err(refusal(library, name, `its field "${echoInput(field)}" has a type with no Tuff form`));

    fields.push(`${field} : ${type}`);
  }

  const generics = params.length === 0 ? "" : `<${params.join(", ")}>`;
  return ok({ declaration: `struct ${name}${generics} { ${fields.join(", ")} }`, uses: [...scope.uses] });
}

/** The exported interfaces of a library. A library that does not parse gives what was read, and running it reports the error. */
export function interfacesOf(library: string, source: string): NativeTypes {
  const file = ts.createSourceFile(`${library}.ts`, source, ts.ScriptTarget.ES2022);
  const exported = file.statements.filter(ts.isInterfaceDeclaration).filter((node) => node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) === true);
  const names = new Set(exported.map((node) => node.name.text));
  return new Map(exported.map((node) => [node.name.text, structOf(library, node, names)]));
}
