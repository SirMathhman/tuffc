// The nodes of a tree that move a value out of its name, as the borrow check found them. The run reads them, so a moved
// value is dropped by its new owner and not by the name it left.
export const movedReads: WeakSet<object> = new WeakSet<object>();
