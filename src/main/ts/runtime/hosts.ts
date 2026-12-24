// The host functions of a compiled program. It calls each one as it is: what an extern fn declares is trusted, so nothing checks
// or converts what goes to a host or comes from it, except a &Str argument, which goes as a JS string, and a &global Str result,
// which comes back as its bytes.

/** A host function, as a run calls it. */
export type Host = (...args: readonly unknown[]) => unknown;

/** The host functions of a run, by the name of the extern fn each gives. */
export type Hosts = Readonly<Record<string, Host>>;
