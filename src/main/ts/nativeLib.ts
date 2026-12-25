import { err, ok, type Result } from "./core/diagnostics/result.ts";

type Future<T> = (accepts: (param: T) => void) => void;

export function toFuture<T>(promise: Promise<T>): Future<Result<T, unknown>> {
  return (accept) => {
    promise
      .then((value) => {
        accept(ok(value));
      })
      .catch((e) => {
        accept(err(e));
      });
  };
}
