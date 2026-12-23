// The checks of views and text: a slice is the n elements of the array o from s, and text is an array or a view of bytes.

/** A slice: the n elements of the array o from s. */
export interface View {
  readonly o: unknown[];
  readonly s: number;
  readonly n: number;
}

function viewOf(array: unknown[]): View {
  return { o: array, s: 0, n: array.length };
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

export interface ViewChecks {
  /** The view of a whole array. */
  view(array: unknown[]): View;
  /** The part of a view from start to end, which are its ends when not given. The checker proved them. Each element is a step. */
  slice(view: View, start: number | undefined, end: number | undefined): View;
  /** Whether two texts, each an array or a view of bytes, are the same. Each byte compared is a step. */
  sameText(left: unknown, right: unknown): boolean;
}

/** step spends what each element of a slice, and each byte compared, costs. */
export function viewChecks(step: () => void): ViewChecks {
  return {
    view: viewOf,
    slice(view, start = 0, end = view.n) {
      for (let count = start; count < end; count += 1) step();

      return { o: view.o, s: view.s + start, n: end - start };
    },
    sameText(left, right) {
      const a = bytesOf(left);
      const b = bytesOf(right);
      let same = a.length === b.length;
      for (let index = 0; same && index < a.length; index += 1) {
        step();
        same = a[index] === b[index];
      }

      return same;
    },
  };
}
