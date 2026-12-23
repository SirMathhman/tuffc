// What a name means where it is compiled: a let the compiled code holds in a slot of the run.

/** A let: the slot that holds its cell, and whether it may be assigned. */
export interface Variable {
  readonly slot: number;
  readonly mutable: boolean;
}

export interface Names {
  readonly variables: ReadonlyMap<string, Variable>;
}

export const NO_NAMES: Names = { variables: new Map() };
