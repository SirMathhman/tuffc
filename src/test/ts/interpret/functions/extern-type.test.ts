import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../../main/ts/interpret/interpret-tuff.ts";
import { ok } from "../../../../main/ts/core/diagnostics/result.ts";
import type { HostFns } from "../../../../main/ts/core/semantics/state/scope.ts";
import { outcomeOf } from "../../outcome.ts";

const HANDLE = "extern type H; extern fn make() : H; extern fn read(h : H) : I32; ";
const BOXED = "extern type P<T>; extern fn box<T>(x : T) : P<T>; extern fn open<T>(p : P<T>) : T; ";

/** Hosts whose values are class instances, which only the host can read. */
const hosts: HostFns = {
  make: () => new Map([["v", 7]]),
  read: (map) => (map instanceof Map ? map.get("v") : 0),
  box: (value) => new Set([value]),
  open: (set) => (set instanceof Set ? [...set][0] : 0),
  id: (value) => value,
};

test.each<[string, number]>([
  [HANDLE + "read(make())", 7],
  [HANDLE + "let a = make(); let b = a; read(b)", 7],
  [HANDLE + "struct S { h : H } let s = S { h : make() }; read(s.h)", 7],
  [HANDLE + "let a = [make(), make()]; let [x, y] = a; read(x)", 7],
  [HANDLE + "fn pass(h : H) : H => h; read(pass(make()))", 7],
  [BOXED + "open<I32>(box<I32>(5))", 5],
  [BOXED + "open(box(5I32))", 5],
  [BOXED + "fn keep<U>(p : P<U>) : P<U> => p; open(keep(box(5I32)))", 5],
  ["extern fn id<T>(x : T) : T; struct S { a : I32 } let s = id(S { a : 3 }); s.a", 3],
])("an extern type: interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input, hosts))).toEqual({ ok: true, value: expected });
});

test.each<[string, string]>([
  [HANDLE + "let a = make(); let b = a; read(a)", "was moved"],
  [HANDLE + "let a = make(); let b = make(); a == b", "extern type"],
  [HANDLE + "H {}", "extern type"],
  [BOXED + "P<I32> {}", "extern type"],
  [BOXED + "let p : P<I32> = box(5I32); let q : P<Bool> = p; 1", "P<Bool>"],
  [HANDLE + "fn drop(H.this) : Void => {}; 1", "cannot have a drop"],
  ["extern type H; type O = H drop f; 1", "not a struct that moves"],
  ["extern type H; extern type H; 1", "already declared"],
  ["extern type H 1", "where \";\" is required"],
  ["extern fn id<T>(x : T) : T; let x = 1; let r = id(&x); 1", "a host cannot pass"],
  ["extern fn id<T>(x : T) : T; fn w<U>(x : U) : U => id(x); w(1)", "a host cannot pass"],
])("an extern type: interpretTuff(%p) is refused", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input, hosts))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});

const NESTED = HANDLE + "struct S { h : H } struct O { s : S } let a = S { h : make() }; let b = S { h : make() }; ";

test.each<[string, string]>([
  [NESTED + "a == b", "field h is the extern type H"],
  [NESTED + "a != b", "field h is the extern type H"],
  [NESTED + "let c = O { s : a }; let d = O { s : b }; c == d", "field s.h is the extern type H"],
  ["extern type H; copy struct S { h : H } 1", "is not copied"],
  [HANDLE + "let h = make(); read(h); read(h)", "was moved"],
  ["extern fn none<T>() : T; let r = none<&I32>(); 1", "a host cannot pass"],
])("an extern type, further: interpretTuff(%p) is refused", (input, cause) => {
  expect(outcomeOf(interpretAndCompileTuff(input, hosts))).toMatchObject({ ok: false, error: { cause: expect.stringContaining(cause) } });
});

test.each<[string, number]>([
  [NESTED + "fn eq(&S.this, other : &S) : Bool => true; if (a == b) 1 else 0", 1],
  [HANDLE + "let u : H | Bool = make(); if (u is H) { read(u) } else { 0 }", 7],
  [HANDLE + "let h = make(); let f = () => read(h); f()", 7],
])("an extern type, further: interpretTuff(%p) returns %p", (input, expected) => {
  expect(outcomeOf(interpretAndCompileTuff(input, hosts))).toEqual({ ok: true, value: expected });
});

/** A handle that is a plain object holding itself. */
function looped(): unknown {
  const handle: Record<string, unknown> = { v: 7 };
  handle.self = handle;
  return handle;
}

/** A handle that is an array holding itself. */
function ringed(): unknown {
  const handle: unknown[] = [7];
  handle.push(handle);
  return handle;
}

/** A plain-object handle that the host changes at each call. */
function counted(): HostFns {
  const handle = { reads: 0 };
  return {
    make: () => handle,
    read: () => {
      handle.reads += 1;
      return 7;
    },
  };
}

test.each<[string, HostFns]>([
  ["a plain object that holds itself", { make: looped, read: () => 7 }],
  ["an array that holds itself", { make: ringed, read: () => 7 }],
  ["a plain object that the host changes", counted()],
])("a handle that is %s replays", (_, given) => {
  expect(outcomeOf(interpretAndCompileTuff(HANDLE + "let x = read(make()); let y = read(make()); y", given))).toEqual({ ok: true, value: 7 });
});
