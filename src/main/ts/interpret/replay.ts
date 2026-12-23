// Records the calls of extern fns that the interpreter makes, and gives the compiled run hosts that replay them, so that a host
// function runs once although the program runs twice.
import type { HostFns } from "../core/semantics/state/scope.ts";
import { pass } from "../runtime/trap.ts";

type HostFn = HostFns[string];

/** One call of a host function: the JSON of its arguments, and what it did. */
interface Call {
  readonly args: string;
  readonly returned?: unknown;
  readonly threw: boolean;
  readonly thrown?: unknown;
}

/** The hosts of the two runs. */
export interface Recording {
  /** The host functions, each recording its calls. */
  readonly recorded: HostFns;
  /** Stand-ins that give each call what the recorded one gave. */
  readonly replayed: HostFns;
  /** Whether the replayed run has made the calls that were recorded: the same ones, with the same arguments, and no fewer. */
  matched(): boolean;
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

function record(calls: Call[], host: HostFn): HostFn {
  return (...args) => {
    const given = JSON.stringify(args);
    try {
      const returned = host(...args);
      calls.push({ args: given, returned, threw: false });
      return returned;
    } catch (thrown) {
      calls.push({ args: given, threw: true, thrown });
      return pass(thrown);
    }
  };
}

export function recording(given: HostFns): Recording {
  const logs = new Map<string, Call[]>();
  const taken = new Map<string, number>();
  const order: string[] = [];
  const made: string[] = [];
  let diverged = false;
  const logOf = (name: string): Call[] => {
    const found = logs.get(name) ?? [];
    logs.set(name, found);
    return found;
  };
  const recorded = wrapped(given, (name, host) => {
    const recorder = record(logOf(name), host);
    return (...args) => {
      order.push(name);
      return recorder(...args);
    };
  });
  const replayed = wrapped(given, (name) => (...args) => {
    const index = taken.get(name) ?? 0;
    taken.set(name, index + 1);
    made.push(name);
    const call = logOf(name)[index];
    diverged ||= call === undefined || call.args !== JSON.stringify(args);
    return call?.threw === true ? pass(call.thrown) : call?.returned;
  });

  return { recorded, replayed, matched: () => !diverged && made.join() === order.join() };
}
