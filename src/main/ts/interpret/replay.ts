// Records the calls of extern fns that the interpreter makes, and gives the compiled run hosts that replay them, so that a host
// function runs once although the program runs twice.
import type { Boundary, FnShape, HostFn, HostFns, Shape } from "../core/semantics/state/boundary.ts";
import type { InterpretTuffError } from "../core/diagnostics/diagnostic.ts";
import { pass } from "../runtime/trap.ts";
import { handles, isCallbackFailure } from "../core/semantics/calls/host/convert.ts";

/** One call of a function of the host: an extern fn's, or one that a host gave. */
interface Call {
  /** Where the functions are among the arguments and in the result, or undefined when none cross. */
  readonly shape: FnShape | undefined;
  readonly args: string;
  /** The calls that the host made, during this one, of the functions that it was given. */
  readonly callbacks: Callback[];
  /** What the call returned: the value itself until it is copied, which the next call or the replay does. */
  returned: unknown;
  /** What the call threw, whether or not anything caught it. */
  threw?: Thrown;
}

/** A value that was thrown. */
interface Thrown {
  readonly value: unknown;
}

/** One call that a host made of a Tuff function: which function, what it gave, and what it got. */
interface Callback {
  readonly id: number;
  /** What the function was given: the values themselves until they are copied, once the interpreter has read them. */
  args: readonly unknown[];
  returned: string;
  threw?: Thrown;
}

/** The hosts of the two runs. */
export interface Recording {
  /** Stand-ins that give each call what the recorded one gave. */
  readonly replayed: HostFns;
  /** What the interpreter's run needs to call the hosts, each of whose calls is recorded. */
  readonly boundary: Boundary;
  /** The error of the first call that needed a host the run was not given. */
  missing(): InterpretTuffError | undefined;
  /** Whether the replayed run has made the calls that were recorded: the same ones, with the same arguments, and no fewer. */
  matched(): boolean;
  /** Whether a recorded call threw this value, so it is the host's own. */
  threw(thrown: unknown): boolean;
}

const identities = new WeakMap<object, number>();
let identified = 0;

/** What stands for a value that is compared by which one it is, such as a handle of an extern type. */
function identity(value: object): string {
  const known = identities.get(value) ?? ++identified;
  identities.set(value, known);
  return `#${known}`;
}

/**
 * The JSON of arguments, the same for objects with the same fields in any order. A bigint is written as its digits and n, and a
 * handle of an extern type, a function, or an object of a class, which may hold anything, is written as which one it is.
 */
function written(args: readonly unknown[]): string {
  return JSON.stringify(args, (_, value: unknown) => {
    if (typeof value === "bigint") return `${value}n`;
    if (typeof value === "function") return identity(value);
    if (typeof value !== "object" || value === null) return value;
    if (handles.has(value)) return identity(value);
    if (Array.isArray(value)) return value;
    if (Object.getPrototypeOf(value) !== Object.prototype) return identity(value);

    return Object.fromEntries(Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)));
  });
}

/** Hosts whose properties are read as those of given are, so that reading one fails where reading the given one does. */
function wrapped(given: HostFns, wrap: (name: string, host: HostFn) => HostFn): HostFns {
  const hosts: Record<string, HostFn> = {};
  for (const name of Object.getOwnPropertyNames(given)) {
    Object.defineProperty(hosts, name, {
      enumerable: true,
      get: (): unknown => {
        const host = given[name];
        return typeof host === "function" ? wrap(name, host) : host;
      },
    });
  }

  return hosts;
}

/**
 * A copy of the arrays and plain objects of a value. A handle of an extern type, or any other object, is kept as it is, since a copy would lose the fields it
 * has from its prototype.
 */
function snapshot(value: unknown): unknown {
  if (typeof value === "object" && value !== null && handles.has(value)) return value;
  if (Array.isArray(value)) return value.map(snapshot);
  if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;

  return Object.fromEntries(Object.entries(value).map(([key, part]) => [key, snapshot(part)]));
}

/** The value as it is compared and kept: a function and Void say nothing by their value. */
function data(value: unknown, shape: Shape): unknown {
  return shape === undefined ? value : undefined;
}

function dataOf(args: readonly unknown[], shape: FnShape | undefined): readonly unknown[] {
  return args.map((arg, index) => data(arg, shape?.params[index]));
}

/** Whether a value crosses as a function. */
function crosses(value: unknown, shape: Shape): shape is FnShape {
  return typeof shape === "object" && typeof value === "function";
}

/** Calls a function that crossed, whose shape says it is one. */
function apply(fn: unknown, args: readonly unknown[]): unknown {
  return typeof fn === "function" ? Reflect.apply(fn, undefined, args) : undefined;
}

/** The calls that the interpreter's run has made of each function of the host, in order, for the compiled run to read. */
interface Log {
  of(key: string): Call[];
  /** Makes the copies still due, before the host runs again and may change what they copy. */
  copy(): void;
  /**
   * Leaves a copy to be made at the next copy: after the interpreter has read the values, which says which of their parts
   * are handles.
   */
  later(copy: () => void): void;
}

function newLog(): Log {
  const logs = new Map<string, Call[]>();
  let due: (() => void)[] = [];
  return {
    of(key) {
      const found = logs.get(key) ?? [];
      logs.set(key, found);
      return found;
    },
    copy() {
      const copies = due;
      due = [];
      for (const copy of copies) copy();
    },
    later(copy) {
      due = [...due, copy];
    },
  };
}

/** The side of the interpreter's run: it records each call that crosses, in either direction. */
interface Recorder {
  /** The recorded form of one call of the host function of an extern fn, whose signature has this shape. */
  extern(name: string, host: HostFn, shape: FnShape | undefined): HostFn;
  readonly order: readonly string[];
  threw(thrown: unknown): boolean;
}

// Each function that crosses takes the next number. The two runs cross the same ones in the same order, so a number names the
// same function in both.
function recorder(log: Log): Recorder {
  const order: string[] = [];
  // The host calls that have not returned, the innermost last.
  const running: Call[] = [];
  const thrownByHosts = new Set<unknown>();
  let crossed = 0;

  /** The recorded form of a function of the host. */
  const hostSide = (key: string, fn: HostFn, signature: FnShape | undefined): HostFn => (...args) => {
    log.copy();
    order.push(key);
    const passed = args.map((arg, index) => tuffSide(arg, signature?.params[index]));
    const call: Call = { shape: signature, args: written(dataOf(args, signature)), callbacks: [], returned: undefined };
    log.of(key).push(call);
    running.push(call);
    let returned: unknown;
    try {
      returned = fn(...passed);
    } catch (thrown) {
      call.threw = { value: thrown };
      thrownByHosts.add(thrown);
      return pass(thrown);
    } finally {
      running.pop();
    }
    const result = signature?.result;
    if (crosses(returned, result)) return hostSide(`#${++crossed}`, (...next) => apply(returned, next), result);

    // A host may change what it returned later, so the compiled run is given what it returned at this call.
    call.returned = returned;
    log.later(() => {
      call.returned = snapshot(call.returned);
    });
    return returned;
  };

  /** The recorded form of a value that goes to the host: a Tuff function records each call that the host makes of it. */
  const tuffSide = (value: unknown, shape: Shape): unknown => {
    if (!crosses(value, shape)) return value;

    const id = ++crossed;
    return (...args: readonly unknown[]): unknown => {
      log.copy();
      const passed = args.map((arg, index) => {
        const param = shape.params[index];
        return crosses(arg, param) ? hostSide(`#${++crossed}`, (...next) => apply(arg, next), param) : arg;
      });
      const event: Callback = { id, args: dataOf(args, shape), returned: "" };
      running.at(-1)?.callbacks.push(event);
      log.later(() => {
        event.args = event.args.map(snapshot);
      });
      let returned: unknown;
      try {
        returned = apply(value, passed);
      } catch (thrown) {
        event.threw = { value: thrown };
        return pass(thrown);
      } finally {
        log.copy();
      }
      event.returned = written([data(returned, shape.result)]);
      return tuffSide(returned, shape.result);
    };
  };

  return { extern: hostSide, order, threw: (thrown) => thrownByHosts.has(thrown) };
}

/** The side of the compiled run: stand-ins that give what was recorded, and call what they are given as the host did. */
interface Replayer {
  /** The stand-in for a function of the host, which gives what its recorded calls gave. */
  standIn(key: string): HostFn;
  readonly made: readonly string[];
  diverged(): boolean;
}

/** A function of the compiled run that was given to a host. */
interface Given {
  readonly fn: unknown;
  readonly shape: FnShape;
}

function replayer(log: Log): Replayer {
  const taken = new Map<string, number>();
  const made: string[] = [];
  let diverged = false;
  // The compiled run's functions that were given to a host, by their numbers.
  const registry = new Map<number, Given>();
  let crossed = 0;
  const register = (value: unknown, shape: Shape): void => {
    if (crosses(value, shape)) registry.set(++crossed, { fn: value, shape });
  };

  const standIn = (key: string): HostFn => (...args) => {
    const index = taken.get(key) ?? 0;
    taken.set(key, index + 1);
    made.push(key);
    log.copy();
    const call = log.of(key)[index];
    args.forEach((arg, at) => register(arg, call?.shape?.params[at]));
    diverged ||= call === undefined || call.args !== written(dataOf(args, call.shape));
    let failed: Thrown | undefined;
    for (const event of call?.callbacks ?? []) failed = replayCallback(event) ?? failed;
    // A callback's error that went out through the host goes out again, as the compiled run raised it.
    if (call?.threw !== undefined) return pass(isCallbackFailure(call.threw.value) && failed !== undefined ? failed.value : call.threw.value);

    return typeof call?.shape?.result === "object" ? standIn(`#${++crossed}`) : call?.returned;
  };

  /** Calls the compiled run's function as the host called the interpreter's, and gives what it threw where that one threw. */
  const replayCallback = (event: Callback): Thrown | undefined => {
    const target = registry.get(event.id);
    if (target === undefined) {
      diverged = true;
      return undefined;
    }

    const args = event.args.map((arg, index) => (typeof target.shape.params[index] === "object" ? standIn(`#${++crossed}`) : snapshot(arg)));
    let returned: unknown;
    try {
      returned = apply(target.fn, args);
    } catch (thrown) {
      return event.threw === undefined ? pass(thrown) : { value: thrown };
    }
    diverged ||= event.threw !== undefined || event.returned !== written([data(returned, target.shape.result)]);
    register(returned, target.shape.result);
    return undefined;
  };

  return { standIn, made, diverged: () => diverged };
}

export function recording(given: HostFns): Recording {
  const log = newLog();
  const run = recorder(log);
  const replay = replayer(log);
  const replayed = wrapped(given, (name) => replay.standIn(name));
  // The name of each host function read, which its recorded calls are kept under.
  const names = new WeakMap<HostFn, string>();
  let missing: InterpretTuffError | undefined;
  const boundary: Boundary = {
    hosts: wrapped(given, (name, host) => {
      names.set(host, name);
      return host;
    }),
    unwind: pass,
    crossing: (host, shape) => run.extern(names.get(host) ?? "", host, shape),
    missing: (error) => {
      missing ??= error;
    },
  };

  return { replayed, boundary, missing: () => missing, matched: () => !replay.diverged() && replay.made.join() === run.order.join(), threw: run.threw };
}
