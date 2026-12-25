/** The key that holds the refinement of an annotated let, so a name refined by a let may flow where its refinement is wanted. */
export function refinedKey(name: string): string {
  return `refined ${name}`;
}

/** The key that marks a union name as narrowed by an is test in a branch. It holds the declared type, which a bare this gives. */
export function narrowedKey(name: string): string {
  return `narrowed ${name}`;
}

/** The prefix of the keys that mark a type parameter of a generic body being checked. It has a space, so no name equals it. */
export const TYPE_PARAM_PREFIX = " type ";

/** The key that marks a type parameter of the generic body being checked. */
export function typeParamKey(name: string): string {
  return `${TYPE_PARAM_PREFIX}${name}`;
}

/** The prefix of the keys that mark a type parameter of an enclosing generic body, which a nested fn cannot see. */
export const OUTER_TYPE_PREFIX = " outer type ";

/** The key that marks a type parameter of an enclosing generic body, which a nested fn cannot see. */
export function outerTypeKey(name: string): string {
  return `${OUTER_TYPE_PREFIX}${name}`;
}

/** The key that marks a name declared mut. It has a space, so no name equals it. */
export function mutableKey(name: string): string {
  return `mutable ${name}`;
}

/** The key that holds the let of a name whose kind is a plain number, so an assignment of a sized value can adopt its type. */
export function plainKey(name: string): string {
  return `plain ${name}`;
}

/** The key that marks a name as an out let of the struct a method body reads, which the body may assign only when it is mut. */
export function outFieldKey(name: string): string {
  return `out field ${name}`;
}

/** The key that marks the body of an out fn declared Void, which may change the out lets of its struct. */
export const MUTATING_KEY = "mutating method";

/** The key that marks a let that a method uses and that is not out: a private field of the struct. It has a space, so no name equals it. */
export function capturedKey(name: string): string {
  return `captured ${name}`;
}

/** The prefix of the keys that privateKey gives. */
export const PRIVATE_PREFIX = " private ";

/** The key that marks the body of a method of the struct with this id, and of what is nested in it, which may reach its private fields. */
export function privateKey(id: number): string {
  return `${PRIVATE_PREFIX}${id}`;
}

/** Set in the names of every method body, including one that builds a struct, where a call may not change the struct unnoticed. */
export const MEMBER_KEY = " member body";

/** Bound at the start of a closure's body, so what is declared before it is told apart from what is declared in it. */
export const CLOSURE_KEY = " closure body";

/** Set in the names of an out fn body. It starts with a space. */
export const METHOD_KEY = " method body";

/** The key that marks the body of a loop, which a break may leave. */
export const LOOP_KEY = " loop body";

/** The key that marks a fn that is called before its return type is known. It has a space, so no name equals it. */
export function recursionKey(name: string): string {
  return `recursion ${name}`;
}
