import { expect, test } from "bun:test";
import { interpretAndCompileTuff } from "../../../main/ts/interpret/interpret-tuff.ts";
import type { HostFns } from "../../../main/ts/core/semantics/state/scope.ts";
import { guarded } from "../guards.ts";
import { outcomeOf } from "../outcome.ts";

/** What both sides give: the number they agree on, or the reason of the error. */
function run(source: string, hosts: HostFns = {}): number | string {
  const result = outcomeOf(interpretAndCompileTuff(guarded(source), hosts));
  return result.ok ? result.value : result.error.reason;
}

const DROPS = "let mut n = 0I32; struct D { id : I32 } fn drop(D.this) => { n = (plusI32(timesI32(n, 7I32), D.this.id)) / 2I32; } ";

test.each<[string, number]>([
  // A fn calls the fn that was visible where it was declared, not the latest of the name.
  ["let mut n = 0; fn w() => { n += 1; 0 } fn g() => w(); fn w() => 0; let h = g; if (h is &() => I32) 1 else 0", 0],
  ["let mut n = 0; fn w() => { n += 1; 0 } fn g() => w(); fn w() => 0; let c = () => g(); if (c is &() => I32) 1 else 0", 0],
  ["let mut n = 0; fn w() => { n += 1; 0 } namespace N { fn w() => 0; out fn g() => w(); } let c = () => N::g(); if (c is &() => I32) 1 else 0", 1],
  ["let mut n = 0I32; fn w() => { n = plusI32(n, 1I32); 0 } struct D { id : I32 } fn drop(D.this) => { w(); } fn w() => 0; fn f() => { let a = D { id : 1I32 }; 0 } f(); n", 1],
  // A return out of a construct drops what was built before the lets around it.
  [`${DROPS}fn f() : I32 => { let a = D { id : 3I32 }; let b = [D { id : 5I32 }, { return a.id; D { id : 1I32 } }]; 0I32 } f(); n`, 8],
  [`${DROPS}struct Q { p : D, b : I32 } fn f() : I32 => { let q = Q { p : D { id : 5I32 }, b : 1I32 }; let a = D { id : 3I32 }; let r = Q { p : D { id : 1I32 }, b : { return 2I32; 1I32 } }; q.b } f(); n`, 16],
  // A method call is no mismatch when the plain fn of its name takes another number of arguments.
  ["fn m(x : I32) => x; fn S() => { fn plusI32(a : I32, b : I32) : I32 => { if (b >= 0I32 && a <= I32::MAX - b) { return a + b; } if (b <= 0I32 && a >= I32::MIN - b) { return a + b; } 0I32 } out fn m(v : I32) => plusI32(v, 1I32); this } let s = S(); s.m(1I32)", 2],
  // The array a for loop takes drops when the loop is left early.
  [`${DROPS}fn f() : I32 => { for (e in [D { id : 1I32 }, D { id : 3I32 }]) { return 0I32; } 0I32 } f(); n`, 4],
  [`${DROPS}let y = { for (e in [D { id : 1I32 }, D { id : 3I32 }]) { yield 0I32; } 1I32 }; n`, 4],
])("%s gives %p", (source, value) => {
  expect(run(source)).toBe(value);
});

test("an extern fn called from a drop body runs once", () => {
  let calls = 0;
  const log = (v: unknown): unknown => {
    calls += 1;
    return v;
  };

  expect(run("extern fn log(v : I32) : I32; let mut n = 0I32; struct D { id : I32 } fn drop(D.this) => { n = plusI32(n, log(D.this.id)); } fn f() => { let a = D { id : 1I32 }; 0 } f(); n", { log })).toBe(1);
  expect(calls).toBe(1);
});

test("nested calls that may be methods compile to code of a size that grows with the source", () => {
  const depth = 40;
  const source = `fn m(x:I32,v:I32)=>v; fn S()=>{out fn m(v:I32)=>v; this} let a=1I32; ${"a.m(".repeat(depth)}1I32${")".repeat(depth)}`;
  expect(run(source)).toBe(1);
});
