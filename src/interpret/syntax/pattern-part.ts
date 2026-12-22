/** The kind of a pattern: [a, b] takes the parts of an array, and { x, y } takes the fields of a struct. */
export enum PatternKind {
  Array = "array",
  Struct = "struct",
}

/** One part of a pattern: the name it binds, or undefined for _, and for a struct pattern the field it takes. */
export interface PatternPart {
  readonly name: string | undefined;
  readonly mutable: boolean;
  readonly field?: string;
}
