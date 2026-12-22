// The parts of madge's programmatic API that scripts/diagram.ts uses. madge ships no types.
declare module "madge" {
  interface MadgeTree {
    readonly image: (file: string) => Promise<string>;
  }

  export default function madge(
    paths: readonly string[],
    config: unknown,
  ): Promise<MadgeTree>;
}
