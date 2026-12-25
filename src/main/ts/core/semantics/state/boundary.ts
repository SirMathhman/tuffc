// What crosses between a run and its hosts: the host functions, and what the driver of the run does for them. The driver gives
// all of it together, since only it may throw through a host, and only it records the calls.
import type { InterpretTuffError } from "../../diagnostics/diagnostic.ts";

/** A host function, as a run calls it. */
export type HostFn = (...args: readonly unknown[]) => unknown;

/** The host functions a run may call. An extern fn runs the one of its name. */
export type HostFns = Readonly<Record<string, HostFn>>;

/** Throws, so that an error goes out through the JavaScript of a host. */
export type Unwind = (thrown: unknown) => never;

/** A function that crosses: the shape of each of its parameters and of its result. */
export interface FnShape {
  readonly params: readonly Shape[];
  readonly result: Shape;
}

/** What crosses that is neither a function nor data: Void, whose value says nothing. */
export enum Unit {
  Void = "void",
}

/** What crosses at one place: a function, Void, or data, which is undefined. */
export type Shape = FnShape | Unit | undefined;

/** The hosts of a run, and what crossing to them needs. */
export interface Boundary {
  readonly hosts: HostFns;
  readonly unwind: Unwind;
  /** The function to call for one call of a host function, whose signature has this shape. */
  crossing(host: HostFn, shape: FnShape): HostFn;
  /** Notes that a call needed a host that the run was not given, which fails the run even if a host catches the error. */
  missing(error: InterpretTuffError): void;
}
