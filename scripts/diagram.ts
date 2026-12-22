// Writes diagrams/madge.svg: the module dependency graph, drawn top to bottom with orthogonal edges.
import madge from "madge";

const tree = await madge(["index.ts", "src"], {
  extensions: ["ts"],
  rankdir: "TB",
  graphVizOptions: { G: { splines: "ortho" } },
});
await tree.image("diagrams/madge.svg");
console.log("wrote diagrams/madge.svg");
