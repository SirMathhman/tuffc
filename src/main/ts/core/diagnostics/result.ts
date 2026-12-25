/** What every Result can do. Callers use these, and never ask which side they hold. */
export interface ResultMethods<T, E> {
  /** Runs next on the value. An error stays the same object, and next does not run. */
  andThen<U, F>(next: (value: T) => Result<U, F>): Result<U, E | F>;
  /** Changes the value, and keeps an error as the same object. */
  map<U>(change: (value: T) => U): Result<U, E>;
  /** Changes the error, and keeps a value. */
  mapErr<F>(change: (error: E) => F): Result<T, F>;
  /** Gives what the function for this side gives. */
  match<R>(onOk: (value: T) => R, onErr: (error: E) => R): R;
  ifPresent(use: (value: T) => void): void;
  ifPresentOrElse(use: (value: T) => void, otherwise: (error: E) => void): void;
  ifErr(use: (error: E) => void): void;
  /** The value, or the fallback when this is an error. */
  orElse<U>(fallback: U): T | U;
  isOk(): boolean;
  isErr(): boolean;
}

export interface Ok<T> extends ResultMethods<T, never> {
  readonly ok: true;
  readonly value: T;
}

export interface Err<E> extends ResultMethods<never, E> {
  readonly ok: false;
  readonly error: E;
}

/** A value or an error. Stages return this instead of throwing. */
export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Result<T, never> {
  const self: Ok<T> = {
    ok: true,
    value,
    andThen: (next) => next(value),
    map: (change) => ok(change(value)),
    mapErr: () => self,
    match: (onOk) => onOk(value),
    ifPresent: (use) => use(value),
    ifPresentOrElse: (use) => use(value),
    ifErr: () => {},
    orElse: () => value,
    isOk: () => true,
    isErr: () => false,
  };

  return self;
}

export function err<E>(error: E): Result<never, E> {
  const self: Err<E> = {
    ok: false,
    error,
    andThen: () => self,
    map: () => self,
    mapErr: (change) => err(change(error)),
    match: (_, onErr) => onErr(error),
    ifPresent: () => {},
    ifPresentOrElse: (_, otherwise) => otherwise(error),
    ifErr: (use) => use(error),
    orElse: (fallback) => fallback,
    isOk: () => false,
    isErr: () => true,
  };

  return self;
}
