// The runtime tag of a member of a union: a hash of the type, so a value keeps its tag in any union that holds its member.
// Only the type decides it: a struct is named by the order it is met in, not by the id the parser gave it.
import { isArrayKind, isFnKind, isParamKind, isRefKind, isStructKind, isUnionKind, type Kind } from "../../../core/semantics/types/base/kinds.ts";
import { kindOfType } from "../../../core/semantics/types/type-test.ts";
import { InterpretTuffReason } from "../../../core/diagnostics/reason.ts";
import type { Writer } from "./writer.ts";

/** The canonical text of a type. Undefined for a type that no member of a union holds. */
export function keyOf(writer: Writer, kind: Kind): string | undefined {
  if (typeof kind === "string") return kind;

  const all = (parts: readonly (Kind | undefined)[]): string | undefined => {
    const keys = parts.map((part) => (part === undefined ? undefined : keyOf(writer, part)));
    return keys.includes(undefined) ? undefined : keys.join(",");
  };
  if (isStructKind(kind)) {
    const order = writer.structs.get(kind.struct.id) ?? writer.structs.size;
    writer.structs.set(kind.struct.id, order);
    const args = all(kind.struct.args.map(kindOfType));
    return args === undefined ? undefined : `s${order}<${args}>`;
  }
  if (isUnionKind(kind)) return all(kind.members)?.split(",").sort().join("|");
  if (isArrayKind(kind)) {
    const element = keyOf(writer, kind.element);
    return element === undefined ? undefined : `[${element};${kind.length ?? ""}${kind.slice === true ? "s" : ""}${kind.text === true ? "t" : ""}]`;
  }
  if (isRefKind(kind)) {
    const referent = kind.referent === undefined ? undefined : keyOf(writer, kind.referent);
    return referent === undefined ? undefined : `${kind.writable ? "&mut " : "&"}${referent}`;
  }
  if (isParamKind(kind)) return kind.object === true ? `object${kind.contract?.id}` : undefined;
  if (!isFnKind(kind)) return undefined;

  const parts = all([...kind.params, kind.result]);
  return parts === undefined ? undefined : `fn${kind.mode}(${parts})`;
}

/** The 32-bit FNV-1a hash of a text. */
function hash(text: string): number {
  let result = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) result = Math.imul(result ^ text.charCodeAt(index), 0x01000193) >>> 0;

  return result;
}

/** The tag of a type. Undefined for one without a key, or for two types of one program that hash the same. */
export function tagOf(writer: Writer, kind: Kind): number | undefined {
  const key = keyOf(writer, kind);
  if (key === undefined) return undefined;

  const tag = hash(key);
  const held = writer.tags.get(tag);
  if (held !== undefined && held !== key) {
    writer.refusal = { reason: InterpretTuffReason.BackendMismatch, cause: `the types ${held} and ${key} hash to one tag`, why: "a union value is told apart by the hash of its member's type, and two types of this program hash the same.", fix: "declare the structs in another order, which changes their hashes." };
    return undefined;
  }

  writer.tags.set(tag, key);
  return tag;
}
