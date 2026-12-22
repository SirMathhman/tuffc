// Draws a layout as SVG, with edges made of vertical and horizontal lines.
import type { Graph } from "./diagram-graph.ts";
import type { Layout, Link, Slot } from "./diagram-layout.ts";

const NODE_HEIGHT = 24;
const NODE_SPACING = 16;
const PASSING_WIDTH = 4;
/** The width of one character of a 14px label, and the space around the label. */
const CHARACTER_WIDTH = 7.4;
const LABEL_PADDING = 20;
/** The space between rows, and the extra height for each horizontal line that runs in it. */
const ROW_SPACING = 32;
const TRACK_SPACING = 7;
const MARGIN = 20;
/** One color for the edges from each module, so a line can be followed back to its importer. */
const EDGE_COLORS = ["#8a8a8a", "#d7875f", "#5fafd7", "#87af5f", "#d787af", "#d7af5f", "#5fd7af", "#af87d7"];

interface Box {
  readonly slot: Slot;
  readonly left: number;
  readonly width: number;
  readonly top: number;
}

/** How the edges of one row gap are stacked: each importer has its own horizontal line. */
// eslint-disable-next-line functional/type-declaration-immutability -- every member is readonly, but the rule rates arrays of interfaces ReadonlyDeep
interface Gap {
  readonly links: Readonly<readonly Link[]>;
  readonly tracks: Readonly<ReadonlyMap<string, number>>;
}

/** The text with the characters that XML reserves written as entities. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function widthOf(slot: Slot): number {
  return slot.passing ? PASSING_WIDTH : slot.file.length * CHARACTER_WIDTH + LABEL_PADDING;
}

function rowWidth(row: readonly Slot[]): number {
  return row.reduce((sum, slot) => sum + widthOf(slot) + NODE_SPACING, -NODE_SPACING);
}

function center(box: Box): number {
  return box.left + box.width / 2;
}

function gapBelow(row: readonly Slot[], links: readonly Link[]): Gap {
  const keys = new Set(row.map((slot) => slot.key));
  const leaving = links.filter((link) => keys.has(link.from));
  const sources = row.map((slot) => slot.file).filter((file) => leaving.some((link) => link.source === file));

  return { links: leaving, tracks: new Map(sources.map((source, index) => [source, index])) };
}

/** Each slot's box, with every row centered on the widest one. */
function boxesOf(layout: Layout, gaps: readonly Gap[], width: number): ReadonlyMap<string, Box> {
  const boxes = new Map<string, Box>();
  let top = MARGIN;
  for (const [index, row] of layout.rows.entries()) {
    let left = MARGIN + (width - rowWidth(row)) / 2;
    for (const slot of row) {
      boxes.set(slot.key, { slot, left, width: widthOf(slot), top });
      left += widthOf(slot) + NODE_SPACING;
    }

    top += NODE_HEIGHT + ROW_SPACING + (gaps[index]?.tracks.size ?? 0) * TRACK_SPACING;
  }

  return boxes;
}

/** Where an edge enters a module: the edges into it are spread along its top, left to right. */
function entryX(target: Box, link: Link, links: readonly Link[], boxes: ReadonlyMap<string, Box>): number {
  if (target.slot.passing) return center(target);

  const sources = links
    .filter((other) => other.to === link.to)
    .sort((a, b) => {
      const from = boxes.get(a.from);
      const to = boxes.get(b.from);
      return (from === undefined ? 0 : center(from)) - (to === undefined ? 0 : center(to));
    });

  return target.left + (target.width * (sources.indexOf(link) + 1)) / (sources.length + 1);
}

function edge(link: Link, gap: Gap, links: readonly Link[], boxes: ReadonlyMap<string, Box>, color: string): string {
  const from = boxes.get(link.from);
  const to = boxes.get(link.to);
  if (from === undefined || to === undefined) return "";

  const track = from.top + NODE_HEIGHT + ROW_SPACING / 2 + (gap.tracks.get(link.source) ?? 0) * TRACK_SPACING;
  const x = entryX(to, link, links, boxes);
  // A passing slot is crossed from top to bottom; an edge into a module ends at its top with an arrow.
  const end = to.slot.passing ? to.top + NODE_HEIGHT : to.top;
  const line = `<path fill="none" stroke="${color}" d="M${center(from)},${from.top + NODE_HEIGHT}V${track}H${x}V${end}"/>`;
  if (to.slot.passing) return line;

  return `${line}<path fill="${color}" d="M${x - 3.5},${end - 7}L${x},${end}L${x + 3.5},${end - 7}Z"/>`;
}

function node(box: Box, graph: Graph): string {
  const color = (graph.get(box.slot.file)?.length ?? 0) === 0 ? "#cfffac" : "#c6c5fe";

  return (
    `<rect x="${box.left}" y="${box.top}" width="${box.width}" height="${NODE_HEIGHT}" rx="4" fill="#111111" stroke="${color}"/>` +
    `<text x="${center(box)}" y="${box.top + NODE_HEIGHT - 7}" fill="${color}">${escape(box.slot.file)}</text>`
  );
}

export function draw(graph: Graph, layout: Layout): string {
  const width = Math.max(...layout.rows.map(rowWidth));
  const gaps = layout.rows.map((row) => gapBelow(row, layout.links));
  const boxes = boxesOf(layout, gaps, width);
  const height = Math.max(...[...boxes.values()].map((box) => box.top)) + NODE_HEIGHT + MARGIN;
  const sources = [...graph.keys()];
  const color = (source: string): string => EDGE_COLORS[sources.indexOf(source) % EDGE_COLORS.length] ?? "#8a8a8a";
  const edges = gaps.flatMap((gap) => gap.links.map((link) => edge(link, gap, layout.links, boxes, color(link.source))));
  const nodes = [...boxes.values()].filter((box) => !box.slot.passing).map((box) => node(box, graph));
  const size = `${Math.ceil(width + 2 * MARGIN)}`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${height}" viewBox="0 0 ${size} ${height}" font-family="Arial, sans-serif" font-size="14" text-anchor="middle">`,
    `<rect width="100%" height="100%" fill="#111111"/>`,
    ...edges,
    ...nodes,
    `</svg>`,
    "",
  ].join("\n");
}
