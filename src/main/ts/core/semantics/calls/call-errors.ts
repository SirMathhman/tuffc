import { FILES, InterpretTuffReason, echoInput, interpretError, type InterpretTuffError } from "../../diagnostics/diagnostic.ts";
import type { TypeExpr } from "../../syntax/base/ast.ts";
import { aKind, type Kind } from "../types/base/kinds.ts";
import { kindOfType } from "../types/type-test.ts";

/** The errors of a call to a fn, which the checker and the run both report. */

/** Starts the name of the temporary that holds a value a method is called on. It has a space, so no program can write it. */
const TEMPORARY = " receiver ";

/** How a message names a call's receiver: the name, or the value before .method when the receiver is a temporary. */
function receiverText(receiver: string, method: string): string {
  return receiver.startsWith(TEMPORARY) ? `the value before .${echoInput(method)}` : `"${echoInput(receiver)}"`;
}

export function unknownFunction(file: string, source: string, name: string): InterpretTuffError {
  if (name.startsWith(TEMPORARY)) {
    const method = name.slice(name.lastIndexOf(".") + 1);
    return interpretError(
      InterpretTuffReason.UnknownIdentifier,
      file,
      echoInput(source),
      `the value before .${echoInput(method)} has no method named "${echoInput(method)}"`,
      "a method call runs a method of the value, or a function that takes it as its receiver, and there is neither.",
      `declare a function with a receiver before the call, or call a method that the value has.`,
    );
  }

  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    file,
    echoInput(source),
    `no function named "${echoInput(name)}" is declared before this call`,
    "a call runs a function, and no function of that name is declared before this point.",
    `declare it with fn before the call, such as fn ${echoInput(name)}() : I32 => 1;`,
  );
}

export function typeArityMismatch(file: string, source: string, name: string, wanted: number, given: number): InterpretTuffError {
  const word = (count: number): string => `${count} type argument${count === 1 ? "" : "s"}`;

  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `"${echoInput(name)}" takes ${word(wanted)}, but the call gives ${given}`,
    "a call of a generic function gives one type argument for each type parameter, or none when its arguments give every one, and this call does neither.",
    `give exactly ${word(wanted)} in angle brackets after "${echoInput(name)}", or remove them when the function has no type parameters.`,
  );
}

/** The error for a let in a nested fn whose annotation names a type parameter of the generic body around the fn. */
export function outerTypeLet(source: string, name: string, param: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the let "${echoInput(name)}" in a nested function names the type ${param}, a type parameter of an enclosing generic function, which a nested function cannot see`,
    "a nested function is declared inside a generic body, and that body's type arguments are not passed to it.",
    `declare "${echoInput(name)}" outside the nested function, or pass the value of type ${param} as a parameter.`,
  );
}

export function nestedParamMismatch(source: string, name: string, param: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the function "${echoInput(name)}" names the type parameter ${param} of an enclosing function, which a nested function cannot see`,
    "a nested function is declared inside a generic body, and that body's type arguments are not passed to it.",
    `declare "${echoInput(name)}" outside the generic body, or pass the value of type ${param} as a parameter.`,
  );
}

export function arityMismatch(file: string, source: string, name: string, wanted: number, given: number): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    file,
    echoInput(source),
    `"${echoInput(name)}" takes ${wanted} argument${wanted === 1 ? "" : "s"}, but the call passes ${given}`,
    "a function's parameters fix how many arguments a call passes, and this call passes another number.",
    `pass exactly ${wanted} argument${wanted === 1 ? "" : "s"} to "${echoInput(name)}", or change its declaration.`,
  );
}

/** A method without a return type whose body is a reference: its result would point at a copy of the struct. */
export function referenceMethod(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `the body of "${echoInput(name)}" is a reference, which a method cannot return, and an exported fn of a namespace cannot return one either, nor can a fn without a return type`,
    "a method's result is a value, since a reference to a field would point at the copy of the struct that the call reads. A fn without a declared return type gives the same kind of result.",
    "give the body the value that the reference points to, instead of a reference to it.",
  );
}

/** A receiver fn whose name is also a method of the struct it receives: the method would be unreachable through the receiver. */
export function methodShadowed(source: string, name: string, struct: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the fn "${echoInput(name)}" has a receiver of ${echoInput(struct)}, which already has a method named "${echoInput(name)}"`,
    "a call NAME.f(...) reads the method of the struct first, so a receiver fn of the same name could never be called through a receiver.",
    `rename the fn, or rename the out fn "${echoInput(name)}" of ${echoInput(struct)}.`,
  );
}

/** A write through a receiver: the receiver is a shared reference, so the method cannot change the struct it reads. */
/** A write through a name that holds a shared reference: the struct it reaches cannot be changed through it. */
export function sharedWrite(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" holds a shared reference, so the struct it reaches cannot be assigned through it`,
    "a shared reference reads the value it points to and cannot change it, and a copy of the reference is the same kind.",
    `assign through a &mut reference instead, or copy the value into a mut let and assign that copy.`,
  );
}

/** A write to a field of a receiver that is not &mut: a shared reference or the struct value cannot be changed by the method. */
export function receiverWrite(source: string, name: string, shared: boolean): InterpretTuffError {
  const holds = shared ? "which holds a shared reference" : "which is the struct value itself";
  const struct = name.slice(0, -".this".length);
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is the receiver of a method, ${holds}, so its fields cannot be assigned`,
    "a method can change its receiver only when the receiver is &mut, since a shared reference or a copied struct cannot be written.",
    `declare the receiver as &mut ${echoInput(struct)}.this, and call the method on a mut name, such as p.f();.`,
  );
}

/** An out fn in a fn with a declared return type: no struct is built from the out names, so no method can be attached to it. */
export function declaredOutFn(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the out fn "${echoInput(name)}" is in a fn with a declared return type, or in an exported fn of a namespace, so no struct has it as a method`,
    "an out fn is a method of the struct that its fn returns. A fn with a declared return type, and an exported fn of a namespace, returns no struct of its own, so it has no out names and cannot hold a method.",
    `remove the out fn, or move it into a private fn without a return type that ends in this, such as fn mk() => { out fn ${echoInput(name)}() => 1; this }; and export the result with out fn ${echoInput(name)}() => mk();.`,
  );
}

/** A Void out fn changes the fields of the struct its caller's name holds, so that name must be declared mut. */
export function mutatingWithoutMut(file: string, source: string, name: string, method: string, takesMut = false): InterpretTuffError {
  // A method that writes &mut this asks for a mutable reference, so the message is the one a borrow of the name gives.
  const cause = takesMut
    ? `"${echoInput(name)}" is not mut and does not reach its struct through a &mut reference, but "${echoInput(method)}" takes &mut this`
    : `"${echoInput(name)}" was declared without mut, but "${echoInput(method)}" changes the fields of the struct it holds`;

  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    file,
    echoInput(source),
    cause,
    "a method that changes its struct writes the fields of the struct its caller's name holds, so that name must be declared mut to allow the call.",
    `declare it as let mut ${echoInput(name)} = ...; to allow the call.`,
  );
}

/** A contract object made from & only reads what it refers to, so it cannot call a &mut this method. */
export function sharedObject(source: string, name: string, method: string, contract: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(method)}" takes &mut this, but "${echoInput(name)}" reaches its ${echoInput(contract)} contract object through &, a shared reference`,
    "a contract object made from &, or reached through &, only reads the value it refers to, and this method may change it.",
    `make the object with ${echoInput(contract)}(&mut value), and write its type as mut ${echoInput(contract)} or &mut ${echoInput(contract)}.`,
  );
}

/** A struct read through a shared path has lost its &mut references, so a method that changes it has none to write through. */
export function sharedCopy(source: string, name: string, method: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(method)}" takes &mut this, but "${echoInput(name)}" was read through a shared reference`,
    "the &mut references in its struct are only & there, and this method may write through them.",
    `take &mut this in the method that reads "${echoInput(name)}", or call a method that does not change it.`,
  );
}

/** A generic method without &mut this whose result, for this instance's type arguments, could write through the struct. */
export function writableResult(source: string, name: string, method: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(method)}" of "${echoInput(name)}" gives a value that holds a &mut, but does not take &mut this, so it reaches that value only as a shared reference`,
    "the type arguments of this instance put a &mut in the result, and a method that does not take &mut this may not hand one out.",
    `take &mut this in "${echoInput(method)}", or build "${echoInput(name)}" with a type argument that holds no &mut.`,
  );
}

/** A write to an out let inside an out fn body that is not Void, which may not change the struct. */
export function outWriteNotVoid(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `the field "${echoInput(name)}" is assigned in an out fn that cannot change the struct`,
    "an out fn changes the struct only when it takes &mut this or is declared Void, and this one does neither, so its write would be dropped.",
    `take the struct by &mut, such as out fn f(&mut this) => { ... }, declare the return type Void, or read the field instead.`,
  );
}

/** A write to an out let inside a Void out fn body, where the out let is not declared mut. */
export function outWriteNotMut(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.ImmutableAssignment,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" was declared without mut, so the out fn cannot assign it`,
    "a Void out fn may assign only the fields declared mut, since the struct's fields keep their mutability.",
    `declare the field with mut, such as let mut ${echoInput(name)} = ...; or out let mut ${echoInput(name)} = ...; to allow the assignment.`,
  );
}

/** A Void value used where a value is required: a Void call or block gives nothing to bind, pass, or operate on. */
export function voidValue(source: string, use: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${use} gives Void, where a value is required`,
    "a fn declared Void gives no value, so its call can only be a statement, and a block that ends in a statement gives Void too.",
    "call the fn as a statement ending in a semicolon, such as g();, and use a value that the code computes instead.",
  );
}

/** An out let or out fn inside an out fn body: the body exports nothing, so the name would be dropped. */
export function methodExport(source: string, name: string, label: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `the ${label} "${echoInput(name)}" is inside an out fn body, which exports nothing, so the name would be dropped`,
    "a method's body is read with the struct's fields and params only, and an out name there is not a field of any struct.",
    `move the ${label} into the body of the fn that returns the struct, outside the out fn.`,
  );
}

/** The error when the name held by a call's receiver does not have the type the method named by name takes as its receiver. */
export function receiverMismatch(source: string, receiver: string, name: string, held: Kind, wanted: TypeExpr): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${receiverText(receiver, name)} is ${aKind(held)}, but "${echoInput(name)}" takes ${aKind(kindOfType(wanted))} as its receiver`,
    "a receiver is matched by its type, so the value before the dot must have the type the method takes.",
    receiver.startsWith(TEMPORARY)
      ? `call "${echoInput(name)}" on a value of the type it takes.`
      : `give "${echoInput(receiver)}" the type the receiver takes, by annotating its let, such as let mut ${echoInput(receiver)} : [I32; 2] = [1, 2];.`,
  );
}

/** The error when the name held by a call's receiver is not a struct, so it has no method named name. */
export function noMethod(source: string, receiver: string, name: string, held: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${receiverText(receiver, name)} is ${aKind(held)}, which has no method named "${echoInput(name)}"`,
    "only a struct has methods, and the methods of a struct are the out fns of the fn that returns it.",
    `call the method on the struct that a fn with out fns returns, or call a plain fn as ${echoInput(name)}(...).`,
  );
}

/** A call of a name that holds a value which is not a function, such as f() after let f = 5;. */
export function notAFunction(source: string, name: string, held: Kind): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    `${echoInput(name)} holds ${aKind(held)}, which is not a function, so it cannot be called`,
    "a call runs a function, and only a fn or a function value can be called.",
    `call a fn by its name, or give ${echoInput(name)} a function value, such as let ${echoInput(name)} = add;.`,
  );
}

/** A generic fn or a fn with a receiver used as a value, which needs its type arguments or its receiver at each call. */
export function genericFnValue(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.MalformedExpression,
    FILES.check,
    echoInput(source),
    `${echoInput(name)} takes type arguments or a receiver, so it cannot be used as a value`,
    "a function value is one fn, and a generic fn or a fn with a receiver needs more at each call than a function value holds.",
    `wrap it in a closure that calls it, such as (x : I32) => ${echoInput(name)}(x).`,
  );
}

/** The error for a method that does not change its struct calling one that does. */
/** The error for a method that calls a name it does not see, which may be itself or a method declared after it. */
export function unseenSibling(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    FILES.check,
    echoInput(source),
    `no function named "${echoInput(name)}" is declared before this call`,
    "a method calls only the methods declared before it, so it cannot call itself or one declared later.",
    `declare fn ${echoInput(name)} above the method that calls it.`,
  );
}

export function mutatingInShared(source: string, name: string): InterpretTuffError {
  return interpretError(InterpretTuffReason.ImmutableAssignment, FILES.check, echoInput(source), `"${echoInput(name)}" changes the struct, and it is called in a method that does not`, "a method changes the struct only when it takes &mut this and declares its result type or gives no value.", "declare the calling method with &mut this and a result type, such as out fn f(&mut this) : Bool => ...;");
}

/** The error for a call that the program writes to a drop, which runs by itself. */
export function writtenDrop(source: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.TypeMismatch,
    FILES.check,
    echoInput(source),
    "drop is called by name, but a drop runs by itself",
    "a value is dropped after its last use, so a written call would run its drop a second time.",
    "remove the call, and let the value be dropped after its last use.",
  );
}

/** The error for a call at or before the place of a fn that declares no return type. */
export function untypedRecursion(source: string, name: string): InterpretTuffError {
  return interpretError(
    InterpretTuffReason.UnknownIdentifier,
    FILES.check,
    echoInput(source),
    `"${echoInput(name)}" is called before its return type is known`,
    "a fn that calls itself, or is called by an earlier fn of its run, is checked after the call, so the call needs a declared return type.",
    `declare the return type, such as fn ${echoInput(name)}() : I32 => ...;, or declare the fn before the call without recursion.`,
  );
}
