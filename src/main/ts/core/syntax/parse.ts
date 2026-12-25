import { misplacedAwait } from "./base/parse-base.ts";
import { locate } from "../diagnostics/locate.ts";
import type { InterpretTuffError } from "../diagnostics/diagnostic.ts";
import { err, ok, type Result } from "../diagnostics/result.ts";
import type { Token } from "./base/tokenize.ts";
import { parseBody, parseBraced } from "./statements/parse-block.ts";
import { blockNode } from "./forms/parse-expr.ts";
import { placeholderPosition } from "./nodes/ast-kinds.ts";
import { freePlaceholders } from "./base/names.ts";
import type { Expr } from "./base/ast.ts";
import { malformed, type Context } from "./forms/parse-expr.ts";
import type { NativeImport, ImportedTypes, ModuleTypes } from "./base/parse-base.ts";

export type { Expr, Statement } from "./base/ast.ts";

/*
 * Grammar:
 *
 *   Program      = Body                      (must end in a final expression)
 *   Body         = Statement* Expression?    (Expression? absent only in a block)
 *   Statement    = Let | Assign | AssignDeref | Expression ";" | BlockStatement | IfStatement | WhileStatement
 *   BlockStatement = "{" Statement* "}"      (no final expression)
 *   Let          = "let" "mut"? NAME (":" Type)? "=" Expression ";"
 *   Assign       = NAME ("=" | OP "=") Expression ";"   (OP "=" means NAME = NAME OP Expression, OP one of + - * /)
 *   AssignDeref  = "*"+ NAME Suffix* "=" Expression ";"   (the last reference must be &mut)
 *   Expression   = Ref | And ("||" And)*     (every level is left associative)
 *   Ref          = "&" "mut"? NAME ("[" Expression "]")*   (no operator may follow it)
 *   Type         = SizedType | "Bool" | "[" Type ";" NUMBER "]" | "&" "mut"? Type | NAME
 *   And          = Equality ("&&" Equality)*
 *   Equality     = Ordering (("==" | "!=") Ordering)*
 *   Ordering     = Sum (("<" | ">" | "<=" | ">=") Sum)*
 *   Sum          = Term (("+" | "-") Term)*
 *   Term         = Operand (("*" | "/") Operand)*
 *   TypeAlias    = "type" NAME "=" Type ";"   (no value; the name stands for exactly Type)
 *   OwnedType    = "type" NAME [TypeParams] "=" Type "drop" NAME ";"   (Type is a struct or array; the fn drops the owned type)
 *   Struct       = "copy"? "struct" NAME "{" "mut"? NAME ":" Type ("," "mut"? NAME ":" Type)* "}"   (no ";" after it)
 *   Namespace    = "namespace" NAME "{" ("out"? (Fn | OutFn | Struct | TypeAlias | Namespace))* "}"
 *   Path         = NAME ("::" NAME)+   (reaches an out member: a call, a literal, or a type)
 *   Literal      = NAME "{" NAME ":" Expression ("," NAME ":" Expression)* "}"
 *   Suffix       = "[" Expression "]" | "." NAME   (after an Operand, and in an assignment target)
 *   Operand      = NUMBER | "true" | "false" | NAME | "*"+ NAME Suffix* | "!" Operand
 *                | "(" Expression ")" | BlockExpression | IfExpression
 *   IfExpression = "if" Operand (Operand | Ref) "else" (Operand | Ref)
 *   IfStatement  = "if" Operand Branch ("else" Branch)?   (no ";" after it)
 *   WhileStatement = "while" Operand "{" Statement* "}"   (no final value; no ";" after it)
 *   ForStatement   = "for" "(" NAME "in" Operand ")" "{" Statement* "}"   (no final value; no ";" after it)
 *   Branch       = "{" Statement* "}" | Assign | AssignDeref   (no let in a bare branch)
 *   BlockExpression = "{" Statement* Expression "}"
 *
 * A block with a final expression is a block expression. It cannot start a
 * statement, and no expression statement may contain one.
 */

/**
 * Builds an expression tree from tokens. Binding from tightest: !, then * /,
 * + -, ordering, equality, &&, ||. Binary operators associate to the left, and
 * parentheses group one expression.
 * The top level and braces hold statements followed by an optional final
 * expression. The top level must end in an expression. Every token must be
 * consumed.
 */
export function parse(
  source: string,
  tokens: Token[],
  required?: NativeImport[],
  imported?: ImportedTypes,
  exported?: Map<string, ModuleTypes>,
): Result<Expr, InterpretTuffError> {
  const ctx: Context = { source, tokens, parseBlock: parseBraced, types: new Map(), aliasParams: new Map(), paths: new Set(), namespaces: new Set(), modules: new Set(), required, imported, exported, closureBodies: new Set(), awaits: new Map(), suffixAwaits: new Map() };
  return parseBody(ctx, undefined, 0, []).andThen((body) => {
    const [misplaced] = ctx.suffixAwaits.keys();
    const refused = misplaced === undefined ? ok(undefined) : misplacedAwait<Expr>(ctx, misplaced + 1);
    return refused.andThen(() => {
      const { statements, result } = body.node;
      if (result === undefined) {
        return err(
          malformed(
            source,
            `input ends at ${locate(source, source.length)} after a statement, where a final expression is required`,
            "a program ends with a value, and its last statement was not followed by one.",
            `end the block or program with a final expression, such as { 1; 2 }`,
          ),
        );
      }

      const tree = blockNode(statements, result);
      const [free] = freePlaceholders(tree);
      if (free !== undefined) {
        return err(
          malformed(
            source,
            `found "_" at ${locate(source, tokens[placeholderPosition(free)]?.index ?? source.length)}, outside a call argument`,
            "a _ is a parameter of the closure that a call argument is, and no call argument holds this one.",
            "write it in a call argument, such as map(_ + 1), or name the parameter, such as x => x + 1.",
          ),
        );
      }

      return ok(tree);
    });
  });
}
