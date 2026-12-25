// A Result has methods, which toEqual compares by identity. A test reads it as this plain object instead.
import type { Result } from "../../main/ts/core/diagnostics/result.ts";

export interface PlainOk<T> {
  readonly ok: true;
  readonly value: T;
}

export interface PlainErr<E> {
  readonly ok: false;
  readonly error: E;
}

export type PlainOutcome<T, E> = PlainOk<T> | PlainErr<E>;

export function outcomeOf<T, E>(result: Result<T, E>): PlainOutcome<T, E> {
  return result.match<PlainOutcome<T, E>>(
    (value) => ({ ok: true, value }),
    (error) => ({ ok: false, error }),
  );
}
