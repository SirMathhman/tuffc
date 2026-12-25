// Loops over Results. Each is a plain loop, so a long input does not grow the stack, and each stops at the first error.
import { ok, type Result } from "./result.ts";

/** A loop that goes on, with the state of its next turn. */
export interface GoOn<S> {
  readonly done: false;
  readonly state: S;
}

/** A loop that is over, with what it gives. */
export interface Done<T> {
  readonly done: true;
  readonly value: T;
}

export type Turn<S, T> = GoOn<S> | Done<T>;

export function goOn<S>(state: S): GoOn<S> {
  return { done: false, state };
}

export function done<T>(value: T): Done<T> {
  return { done: true, value };
}

/** Runs step from start until it says the loop is done. */
export function loopResults<S, T, E>(start: S, step: (state: S) => Result<Turn<S, T>, E>): Result<T, E> {
  let state = start;

  while (true) {
    const turn = step(state);
    // An error holds no value, so it is a Result of any value type, and it goes on as the same object.
    if (!turn.ok) return turn;
    if (turn.value.done) return ok(turn.value.value);

    state = turn.value.state;
  }
}

/** Takes each item into the value so far. */
export function foldResults<T, A, E>(items: Iterable<T>, start: A, step: (sofar: A, item: T, index: number) => Result<A, E>): Result<A, E> {
  let sofar = start;
  let index = 0;

  for (const item of items) {
    const next = step(sofar, item, index);
    if (!next.ok) return next;

    sofar = next.value;
    index += 1;
  }

  return ok(sofar);
}

/** The values of every item, or the first error. */
export function allResults<T, U, E>(items: Iterable<T>, each: (item: T, index: number) => Result<U, E>): Result<U[], E> {
  const values: U[] = [];
  let index = 0;

  for (const item of items) {
    const next = each(item, index);
    if (!next.ok) return next;

    values.push(next.value);
    index += 1;
  }

  return ok(values);
}

/** Runs step for each item, for its effects, and stops at the first error. */
export function eachResult<T, E>(items: Iterable<T>, step: (item: T) => Result<unknown, E>): Result<void, E> {
  for (const item of items) {
    const next = step(item);
    if (!next.ok) return next;
  }

  return ok(undefined);
}

/** Runs the step of the side that the condition takes, for its effects, and gives its error. */
export function whenResult<E>(condition: boolean, then: () => Result<unknown, E>, otherwise?: () => Result<unknown, E>): Result<void, E> {
  const side = condition ? then : otherwise;
  if (side === undefined) return ok(undefined);

  const ran = side();
  if (!ran.ok) return ran;

  return ok(undefined);
}
