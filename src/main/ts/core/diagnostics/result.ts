/**
 * A value or an error. Stages return this instead of throwing. Callers use these methods, and never ask which side they hold.
 * It is one interface and no union, so it has no key that tells the sides apart, and a .tuff file can name it.
 */
export interface Result<T, E> {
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

interface Ok<T> extends Result<T, never> {
  readonly value: T;
}

interface Err<E> extends Result<never, E> {
  readonly error: E;
}

// The methods of each side are shared through a prototype, so that making a Result costs no more than making a plain object.
const OK_METHODS: Result<unknown, never> & ThisType<Ok<unknown>> = {
  andThen(next) {
    return next(this.value);
  },
  map(change) {
    return ok(change(this.value));
  },
  mapErr() {
    return this;
  },
  match(onOk) {
    return onOk(this.value);
  },
  ifPresent(use) {
    use(this.value);
  },
  ifPresentOrElse(use) {
    use(this.value);
  },
  ifErr() { },
  orElse() {
    return this.value;
  },
  isOk: () => true,
  isErr: () => false,
};

const ERR_METHODS: Result<never, unknown> & ThisType<Err<unknown>> = {
  andThen() {
    return this;
  },
  map() {
    return this;
  },
  mapErr(change) {
    return err(change(this.error));
  },
  match(_, onErr) {
    return onErr(this.error);
  },
  ifPresent() { },
  ifPresentOrElse(_, otherwise) {
    otherwise(this.error);
  },
  ifErr(use) {
    use(this.error);
  },
  orElse(fallback) {
    return fallback;
  },
  isOk: () => false,
  isErr: () => true,
};

/** An Ok while it is being made. */
interface UnbuiltOk<T> extends Result<T, never> {
  value: T;
}

/** An Err while it is being made. */
interface UnbuiltErr<E> extends Result<never, E> {
  error: E;
}

export function ok<T>(value: T): Result<T, never> {
  const self: UnbuiltOk<T> = Object.create(OK_METHODS);
  self.value = value;

  return self;
}

export function err<E>(error: E): Result<never, E> {
  const self: UnbuiltErr<E> = Object.create(ERR_METHODS);
  self.error = error;

  return self;
}
