export function interpretTuff(tuffSourceCode : string) : number {
  if (!/^[0-9]+$/.test(tuffSourceCode)) {
    throw new Error(
      `interpretTuff: input ${JSON.stringify(tuffSourceCode)} in index.ts is not a decimal integer. ` +
      `Cause: only source text made of the digits 0-9 is supported so far. ` +
      `Fix: pass a non-empty string of digits, such as "1".`
    );
  }
  return Number(tuffSourceCode);
}
