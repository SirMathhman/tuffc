// The check also answers questions about a kind, for the move check. Such a query must not change what the check recorded.
let depth = 0;

/** Runs run as a query: the records that the check keeps for the borrow check and the run are not written during it. */
export function asQuery<T>(run: () => T): T {
  depth += 1;
  try {
    return run();
  } finally {
    depth -= 1;
  }
}

/** Whether a query is running. */
export function isQuery(): boolean {
  return depth > 0;
}
