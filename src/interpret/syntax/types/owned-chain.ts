// The chain of owned type names that a struct or array type carries. "owned type A = B;" gives B's type the chain [A, ...B's chain].
// Type checks ignore the chain: it only chooses the drop of a value.

/** The names of the owned types a type is, most specific first. Undefined for a type that is no owned type. */
export type OwnedChain = readonly string[] | undefined;

export function sameChain(a: OwnedChain, b: OwnedChain): boolean {
  return (a?.length ?? 0) === (b?.length ?? 0) && a?.[0] === b?.[0];
}

/**
 * The chain of a value of the actual chain stored in a place of the target chain. The value takes the target's chain when the
 * target is an owned type of what the value is. Otherwise it keeps its own, so a value never loses an owned type it was given.
 */
export function storedChain(target: OwnedChain, actual: OwnedChain): OwnedChain {
  const wanted = target ?? [];
  const has = actual ?? [];
  const start = wanted.length - has.length;

  return start >= 0 && has.every((name, index) => name === wanted[start + index]) ? target : actual;
}
