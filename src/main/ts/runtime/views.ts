// The operations on views and text: a slice is the n elements of the array o from s, and text is an array or a view of bytes.

/** A slice: the n elements of the array o from s. */
export interface View {
  /** Marks a value that a copy shares, as a reference has. */
  readonly "&": number;
  readonly o: unknown[];
  readonly s: number;
  readonly n: number;
}

function viewOf(array: unknown[]): View {
  return { "&": 1, o: array, s: 0, n: array.length };
}

function isView(value: unknown): value is View {
  return typeof value === "object" && value !== null && "o" in value && "s" in value && "n" in value;
}

/** The bytes of a text, which is an array or a view of one. */
function bytesOf(text: unknown): readonly unknown[] {
  if (isView(text)) return text.o.slice(text.s, text.s + text.n);

  return Array.isArray(text) ? text : [];
}

/** The arguments the program was given: a view of a view of the bytes of each. */
export function argsView(args: readonly string[]): View {
  return viewOf(args.map((arg) => viewOf([...new TextEncoder().encode(arg)])));
}

export interface ViewOps {
  /** The view of a whole array. */
  view(array: unknown[]): View;
  /** The part of a view from start to end, which are its ends when not given. The checker proved them. */
  slice(view: View, start: number | undefined, end: number | undefined): View;
  /** Whether two texts, each an array or a view of bytes, are the same. */
  sameText(left: unknown, right: unknown): boolean;
  /** The JS string of a text, which is an array or a view of bytes, decoded as UTF-8 with U+FFFD for a byte that is not UTF-8. */
  text(text: unknown): string;
  /** The JS array of the texts of a slice of texts, such as a &[&Str], each decoded as text decodes one. */
  texts(list: unknown): string[];
  /** The view of the UTF-8 bytes of a JS string that a host returned, which is kept for the whole run. */
  hosted(returned: unknown): View;
}

export const viewOps: ViewOps = {
  view: viewOf,
  hosted(returned) {
    return viewOf(Array.from(new TextEncoder().encode(String(returned))));
  },
  text(text) {
    return new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(bytesOf(text), Number));
  },
  texts(list) {
    return bytesOf(list).map((text) => viewOps.text(text));
  },
  slice(view, start = 0, end = view.n) {
    return { "&": 1, o: view.o, s: view.s + start, n: end - start };
  },
  sameText(left, right) {
    const a = bytesOf(left);
    const b = bytesOf(right);
    let same = a.length === b.length;
    for (let index = 0; same && index < a.length; index += 1) {
      same = a[index] === b[index];
    }

    return same;
  },
};
