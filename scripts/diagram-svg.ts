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
/** The space inside a folder box around its contents, and the height of its name. */
const FOLDER_PADDING = 12;
const TITLE_HEIGHT = 28;
/** How far from the middle of a module an edge that points up meets it. */
const BACK_OFFSET = 10;
/** One color for the edges from each module, so a line can be followed back to its importer. */
const EDGE_COLORS = ["#8a8a8a", "#d7875f", "#5fafd7", "#87af5f", "#d787af", "#d7af5f", "#5fd7af", "#af87d7"];

/** A drawing with its top left corner at 0,0. */
export interface Content {
  readonly width: number;
  readonly height: number;
  readonly body: string;
}

interface Box {
  readonly slot: Slot;
  readonly left: number;
  readonly width: number;
  readonly top: number;
  readonly height: number;
}

/** A row of boxes and the horizontal lines below it: each importer has its own. */
// eslint-disable-next-line functional/type-declaration-immutability -- every member is readonly, but the rule rates arrays of interfaces ReadonlyDeep
interface Row {
  readonly slots: Readonly<readonly Slot[]>;
  readonly links: Readonly<readonly Link[]>;
  readonly tracks: Readonly<ReadonlyMap<string, number>>;
  readonly height: number;
}

/** The text with the characters that XML reserves written as entities. */
function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function labelWidth(name: string): number {
  return name.length * CHARACTER_WIDTH + LABEL_PADDING;
}

function colorOf(leaf: boolean): string {
  return leaf ? "#cfffac" : "#c6c5fe";
}

function rectangle(width: number, height: number, color: string): string {
  return `<rect width="${width}" height="${height}" rx="4" fill="#111111" stroke="${color}"/>`;
}

function label(name: string, width: number, color: string): string {
  return `<text x="${width / 2}" y="${NODE_HEIGHT - 7}" fill="${color}">${escape(name)}</text>`;
}

/** A module's box. leaf is set when the module imports nothing. */
export function fileBox(name: string, leaf: boolean): Content {
  const width = labelWidth(name);
  const color = colorOf(leaf);

  return { width, height: NODE_HEIGHT, body: rectangle(width, NODE_HEIGHT, color) + label(name, width, color) };
}

/** A folder's box around the drawing of what it holds. */
export function box(name: string, leaf: boolean, inside: Content): Content {
  const width = Math.max(inside.width, labelWidth(name)) + 2 * FOLDER_PADDING;
  const height = TITLE_HEIGHT + inside.height + FOLDER_PADDING;
  const color = colorOf(leaf);
  const body = `<g transform="translate(${(width - inside.width) / 2},${TITLE_HEIGHT})">${inside.body}</g>`;

  return { width, height, body: rectangle(width, height, color) + label(name, width, color) + body };
}

function center(of: Box): number {
  return of.left + of.width / 2;
}

/** Where an edge leaves the upper box. An edge that points up stays clear of the others. */
function exitX(from: Box, link: Link): number {
  return center(from) + (link.back && !from.slot.passing ? BACK_OFFSET : 0);
}

/** Where an edge meets the lower box: the edges there are spread along its top, left to right. */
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

function arrow(x: number, y: number, direction: 1 | -1, color: string): string {
  return `<path fill="${color}" d="M${x - 3.5},${y - 7 * direction}L${x},${y}L${x + 3.5},${y - 7 * direction}Z"/>`;
}

function edge(link: Link, row: Row, links: readonly Link[], boxes: ReadonlyMap<string, Box>, color: string): string {
  const from = boxes.get(link.from);
  const to = boxes.get(link.to);
  if (from === undefined || to === undefined) return "";

  const track = from.top + row.height + ROW_SPACING / 2 + (row.tracks.get(link.source) ?? 0) * TRACK_SPACING;
  const start = exitX(from, link);
  const x = entryX(to, link, links, boxes);
  const bottom = from.top + from.height;
  // A passing slot is crossed from top to bottom; an edge into a box ends at its top.
  const end = to.slot.passing ? to.top + to.height : to.top;
  const line = `<path fill="none" stroke="${color}" d="M${start},${bottom}V${track}H${x}V${end}"/>`;
  if (link.back) return from.slot.passing ? line : line + arrow(start, bottom, -1, color);

  return to.slot.passing ? line : line + arrow(x, end, 1, color);
}

function rowOf(slots: readonly Slot[], links: readonly Link[], contents: ReadonlyMap<string, Content>): Row {
  const keys = new Set(slots.map((slot) => slot.key));
  const leaving = slots.flatMap((slot) => links.filter((link) => link.from === slot.key));
  const sources = [...new Set(leaving.map((link) => link.source))];
  const heights = slots.map((slot) => (slot.passing ? NODE_HEIGHT : (contents.get(slot.file)?.height ?? NODE_HEIGHT)));

  return {
    slots,
    links: links.filter((link) => keys.has(link.from)),
    tracks: new Map(sources.map((source, index) => [source, index])),
    height: Math.max(...heights),
  };
}

/** Each slot's box, with every row centered on the widest one. */
function boxesOf(rows: readonly Row[], contents: ReadonlyMap<string, Content>, width: number): ReadonlyMap<string, Box> {
  const boxes = new Map<string, Box>();
  const widthOf = (slot: Slot): number => (slot.passing ? PASSING_WIDTH : (contents.get(slot.file)?.width ?? 0));
  let top = 0;
  for (const row of rows) {
    let left = (width - rowWidth(row.slots, contents)) / 2;
    for (const slot of row.slots) {
      const height = slot.passing ? row.height : (contents.get(slot.file)?.height ?? NODE_HEIGHT);
      boxes.set(slot.key, { slot, left, width: widthOf(slot), top, height });
      left += widthOf(slot) + NODE_SPACING;
    }

    top += row.height + ROW_SPACING + row.tracks.size * TRACK_SPACING;
  }

  return boxes;
}

function rowWidth(slots: readonly Slot[], contents: ReadonlyMap<string, Content>): number {
  return slots.reduce(
    (sum, slot) => sum + (slot.passing ? PASSING_WIDTH : (contents.get(slot.file)?.width ?? 0)) + NODE_SPACING,
    -NODE_SPACING,
  );
}

/** The drawing of one layout. names orders the edge colors; contentOf draws each box. */
export function drawLevel(names: readonly string[], layout: Layout, contentOf: (name: string) => Content): Content {
  const contents = new Map(names.map((name) => [name, contentOf(name)]));
  const rows = layout.rows.map((slots) => rowOf(slots, layout.links, contents));
  const width = Math.max(...layout.rows.map((slots) => rowWidth(slots, contents)));
  const boxes = boxesOf(rows, contents, width);
  const height = Math.max(...[...boxes.values()].map((placed) => placed.top + placed.height));
  const color = (source: string): string => EDGE_COLORS[names.indexOf(source) % EDGE_COLORS.length] ?? "#8a8a8a";
  const edges = rows.flatMap((row) => row.links.map((link) => edge(link, row, layout.links, boxes, color(link.source))));
  const nodes = [...boxes.values()]
    .filter((placed) => !placed.slot.passing)
    .map((placed) => `<g transform="translate(${placed.left},${placed.top})">${contents.get(placed.slot.file)?.body ?? ""}</g>`);

  return { width, height, body: [...edges, ...nodes].join("\n") };
}

/** The SVG file that shows one drawing. */
export function page(content: Content): string {
  const width = Math.ceil(content.width + 2 * MARGIN);
  const height = Math.ceil(content.height + 2 * MARGIN);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Arial, sans-serif" font-size="14" text-anchor="middle">`,
    `<rect width="100%" height="100%" fill="#111111"/>`,
    `<g transform="translate(${MARGIN},${MARGIN})">`,
    content.body,
    `</g>`,
    `</svg>`,
    "",
  ].join("\n");
}

/** One layout as an SVG file, with a plain box for every module. */
export function draw(graph: Graph, layout: Layout): string {
  const names = [...graph.keys()];

  return page(drawLevel(names, layout, (name) => fileBox(name, (graph.get(name)?.length ?? 0) === 0)));
}
