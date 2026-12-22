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
/** The way one edge is drawn. */
export interface Stroke {
  readonly color: string;
  readonly dashed: boolean;
}

export const PLAIN: Stroke = { color: "#8a8a8a", dashed: false };

const LEGEND_SPACING = 22;
const LEGEND_LINE = 32;

/** A line of the legend: the stroke of an arrow, or the color of a box. */
export interface LegendEntry {
  readonly stroke: Stroke;
  readonly meaning: string;
  readonly isBox?: boolean;
}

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

/** A row of boxes and the horizontal lines below it: each bundle of edges has its own. */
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

/** The color of a box. leaf is set when it imports nothing outside itself. */
export function colorOf(leaf: boolean): string {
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

/** An end of a link, named for the field of Link that holds it. */
enum Side {
  From = "from",
  To = "to",
}

/**
 * Where a link meets a box. The bundles that meet one side of a box are spread along it,
 * in the order of the boxes at their other ends.
 */
function attachX(on: Box, link: Link, side: Side, links: readonly Link[], boxes: ReadonlyMap<string, Box>): number {
  if (on.slot.passing) return center(on);

  const other = side === Side.From ? Side.To : Side.From;
  const ends = new Map<string, number[]>();
  for (const each of links) {
    const far = boxes.get(each[other]);
    if (each[side] !== on.slot.key || far === undefined) continue;

    const found = ends.get(each.bundle) ?? [];
    ends.set(each.bundle, [...found, center(far)]);
  }

  const average = (of: readonly number[]): number => of.reduce((sum, x) => sum + x, 0) / of.length;
  const order = [...ends].sort(([, a], [, b]) => average(a) - average(b)).map(([bundle]) => bundle);

  return on.left + (on.width * (order.indexOf(link.bundle) + 1)) / (order.length + 1);
}

function arrow(x: number, y: number, direction: 1 | -1, color: string): string {
  return `<path fill="${color}" d="M${x - 3.5},${y - 7 * direction}L${x},${y}L${x + 3.5},${y - 7 * direction}Z"/>`;
}

function edge(link: Link, row: Row, links: readonly Link[], boxes: ReadonlyMap<string, Box>, stroke: Stroke): readonly string[] {
  const from = boxes.get(link.from);
  const to = boxes.get(link.to);
  if (from === undefined || to === undefined) return [];

  const track = from.top + row.height + ROW_SPACING / 2 + (row.tracks.get(link.bundle) ?? 0) * TRACK_SPACING;
  const start = attachX(from, link, Side.From, links, boxes);
  const x = attachX(to, link, Side.To, links, boxes);
  const bottom = from.top + from.height;
  // A passing slot is crossed from top to bottom; an edge into a box ends at its top.
  const end = to.slot.passing ? to.top + to.height : to.top;
  const dashes = stroke.dashed ? ` stroke-dasharray="4 3"` : "";
  const line = `<path fill="none" stroke="${stroke.color}"${dashes} d="M${start},${bottom}V${track}H${x}V${end}"/>`;
  if (link.back) return from.slot.passing ? [line] : [line, arrow(start, bottom, -1, stroke.color)];

  return to.slot.passing ? [line] : [line, arrow(x, end, 1, stroke.color)];
}

function rowOf(slots: readonly Slot[], links: readonly Link[], contents: ReadonlyMap<string, Content>): Row {
  const keys = new Set(slots.map((slot) => slot.key));
  const leaving = slots.flatMap((slot) => links.filter((link) => link.from === slot.key));
  const bundles = [...new Set(leaving.map((link) => link.bundle))];
  const heights = slots.map((slot) => (slot.passing ? NODE_HEIGHT : (contents.get(slot.file)?.height ?? NODE_HEIGHT)));

  return {
    slots,
    links: links.filter((link) => keys.has(link.from)),
    tracks: new Map(bundles.map((bundle, index) => [bundle, index])),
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

/** The drawing of one layout. contentOf draws each box, and strokeOf each edge. */
export function drawLevel(
  names: readonly string[],
  layout: Layout,
  contentOf: (name: string) => Content,
  strokeOf: (link: Link) => Stroke = () => PLAIN,
): Content {
  const contents = new Map(names.map((name) => [name, contentOf(name)]));
  const rows = layout.rows.map((slots) => rowOf(slots, layout.links, contents));
  const width = Math.max(...layout.rows.map((slots) => rowWidth(slots, contents)));
  const boxes = boxesOf(rows, contents, width);
  const height = Math.max(...[...boxes.values()].map((placed) => placed.top + placed.height));
  const edges = rows.flatMap((row) => row.links.flatMap((link) => edge(link, row, layout.links, boxes, strokeOf(link))));
  const nodes = [...boxes.values()]
    .filter((placed) => !placed.slot.passing)
    .map((placed) => `<g transform="translate(${placed.left},${placed.top})">${contents.get(placed.slot.file)?.body ?? ""}</g>`);

  return { width, height, body: [...new Set(edges), ...nodes].join("\n") };
}

/** The sample beside a line of the legend: a small box, or a length of arrow. */
function sample(entry: LegendEntry, y: number): string {
  const { color, dashed } = entry.stroke;
  if (entry.isBox) return `<rect y="${y - 7}" width="${LEGEND_LINE}" height="14" rx="4" fill="#111111" stroke="${color}"/>`;

  const dashes = dashed ? ` stroke-dasharray="4 3"` : "";

  return `<line x1="0" y1="${y}" x2="${LEGEND_LINE}" y2="${y}" stroke="${color}"${dashes}/>`;
}

/** The drawing with a legend above it that says what each color and line means. */
export function withLegend(content: Content, entries: Readonly<readonly LegendEntry[]>): Content {
  const lines = entries.map((entry, index) => {
    const y = LEGEND_SPACING * index + LEGEND_SPACING / 2;
    const text = `<text x="${LEGEND_LINE + 8}" y="${y + 5}" fill="${entry.stroke.color}" text-anchor="start">${escape(entry.meaning)}</text>`;

    return sample(entry, y) + text;
  });
  const widths = entries.map(({ meaning }) => LEGEND_LINE + 8 + labelWidth(meaning));
  const width = Math.max(content.width, ...widths);
  const top = LEGEND_SPACING * (entries.length + 1);
  const below = `<g transform="translate(${(width - content.width) / 2},${top})">${content.body}</g>`;

  return { width, height: top + content.height, body: [...lines, below].join("\n") };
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
