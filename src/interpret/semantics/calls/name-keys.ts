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
