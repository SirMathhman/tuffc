// Fails when a directory that git does not ignore holds more than 10 files or more than 10 subdirectories, checked in every
// directory, recursively. Files are the ones git lists as not ignored, tracked or not. Directories are those on disk that git does
// not ignore, so an empty leftover folder counts too.
import { readdirSync } from "node:fs";

export const MAX_FILES = 10;
export const MAX_SUBDIRECTORIES = 10;

/** Folders the walk never enters: git's own store, and dependencies, which are ignored in any case. */
const SKIPPED = new Set([".git", "node_modules"]);

export interface FolderProblem {
  readonly directory: string;
  readonly files: number;
  readonly subdirectories: number;
}

/** The directory that holds a path, or "" for a file at the top level. */
function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");

  return slash === -1 ? "" : path.slice(0, slash);
}

export const MIN_TS_FILES = 2;

/** Every directory above a path, from the top level down, which a path makes exist. */
function ancestorsOf(path: string): readonly string[] {
  const parent = parentOf(path);
  if (parent === "") return [""];

  return [...ancestorsOf(parent), parent];
}

/**
 * The folders that are over a limit: each one holding more files than maxFiles, or more subdirectories than maxSubdirectories.
 * A directory counts even when it holds no file, so an empty folder with subfolders is counted, and so is an empty folder itself.
 */
export function folderProblems(paths: readonly string[], directories: readonly string[] = [], maxFiles = MAX_FILES, maxSubdirectories = MAX_SUBDIRECTORIES): readonly FolderProblem[] {
  const files = new Map<string, number>();
  const children = new Map<string, Set<string>>();

  const place = (chain: readonly string[]): void => {
    for (const [index, directory] of chain.entries()) {
      if (!children.has(directory)) children.set(directory, new Set());

      const above = chain[index - 1];
      if (above !== undefined) children.get(above)?.add(directory);
    }
  };

  for (const path of paths) {
    const parent = parentOf(path);
    files.set(parent, (files.get(parent) ?? 0) + 1);
    place(ancestorsOf(path));
  }
  for (const directory of directories) place(ancestorsOf(`${directory}/_`));

  return [...children.keys()]
    .map((directory) => ({ directory, files: files.get(directory) ?? 0, subdirectories: children.get(directory)?.size ?? 0 }))
    .filter((folder) => folder.files > maxFiles || folder.subdirectories > maxSubdirectories)
    .sort((a, b) => a.directory.localeCompare(b.directory));
}

/** The message for one over-full folder: what it is, its counts, why the limit exists, and how to fix it. */
export function folderMessage(problem: FolderProblem, maxFiles = MAX_FILES, maxSubdirectories = MAX_SUBDIRECTORIES): string {
  const name = problem.directory === "" ? "the top level" : `"${problem.directory}/"`;
  const counts = `${problem.files} ${problem.files === 1 ? "file" : "files"} and ${problem.subdirectories} ${problem.subdirectories === 1 ? "subdirectory" : "subdirectories"}`;

  return [
    `${name} holds ${counts}, where at most ${maxFiles} files and ${maxSubdirectories} subdirectories are allowed.`,
    "  Why: a folder that holds too much is hard to read and to navigate, so each folder stays small enough to scan.",
    "  Fix: move some files or subdirectories into a new subfolder with a clear name, or delete an empty folder, so that no folder goes over the limit.",
  ].join("\n");
}

/** Every folder under dir on disk, as a path relative to the top level with / separators, skipping SKIPPED. */
export function directoriesOnDisk(dir = "", found: string[] = []): string[] {
  const entries = readdirSync(dir === "" ? "." : dir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || SKIPPED.has(entry.name)) continue;

    const path = dir === "" ? entry.name : `${dir}/${entry.name}`;
    found.push(path);
    directoriesOnDisk(path, found);
  }

  return found;
}

export interface ThinFolder {
  readonly directory: string;
  readonly tsFiles: number;
}

/**
 * The subdirectories that hold some .ts files, but fewer than minimum, counting those in their own subfolders.
 * A subdirectory with no .ts file, such as one of docs or of Tuff sources, is not a TypeScript folder and is not checked.
 * The top level is not a subdirectory, so it is never reported.
 */
export function thinFolders(paths: readonly string[], directories: readonly string[], minimum = MIN_TS_FILES): readonly ThinFolder[] {
  return directories
    .map((directory) => ({ directory, tsFiles: paths.filter((path) => path.endsWith(".ts") && path.startsWith(`${directory}/`)).length }))
    .filter((folder) => folder.tsFiles > 0 && folder.tsFiles < minimum)
    .sort((a, b) => a.directory.localeCompare(b.directory));
}

/** The message for one subdirectory with too few .ts files: what it is, its count, why the rule exists, and how to fix it. */
export function thinMessage(folder: ThinFolder, minimum = MIN_TS_FILES): string {
  const count = `${folder.tsFiles} .ts ${folder.tsFiles === 1 ? "file" : "files"}`;

  return [
    `"${folder.directory}/" holds ${count}, where at least ${minimum} are required.`,
    "  Why: a subdirectory of one file adds a level to every path without grouping anything, so each subdirectory groups several modules.",
    "  Fix: move the file into the folder above, or into a sibling folder it belongs with, or add the modules that belong there.",
  ].join("\n");
}

/** The folders of the list that git ignores, which the limit does not count. git decides what is ignored, so .gitignore is the one rule. */
function ignoredByGit(paths: readonly string[]): ReadonlySet<string> {
  const input = paths.map((path) => `${path}/`).join("\n");
  const checked = Bun.spawnSync(["git", "check-ignore", "--no-index", "--stdin"], { stdin: Buffer.from(input) });

  return new Set(checked.stdout.toString().split("\n").map((line) => line.replace(/\/$/, "")).filter((line) => line !== ""));
}

async function main(): Promise<void> {
  const listed = Bun.spawnSync(["git", "ls-files", "-co", "--exclude-standard"]);
  if (listed.exitCode !== 0) {
    console.error(`folder-limits: git could not list the files, which exited with ${listed.exitCode}: ${listed.stderr.toString().trim()}`);
    console.error("  Why: the limit counts the files git does not ignore, so the list is needed to check it.");
    console.error("  Fix: run this from inside the repository, where git can list its files.");
    process.exitCode = 1;

    return;
  }

  const paths = listed.stdout.toString().split("\n").filter((line) => line !== "");
  const onDisk = directoriesOnDisk();
  const ignored = ignoredByGit(onDisk);
  const directories = onDisk.filter((directory) => !ignored.has(directory));
  const found = folderProblems(paths, directories);
  for (const problem of found) console.error(folderMessage(problem));

  const thin = thinFolders(paths, directories);
  for (const folder of thin) console.error(thinMessage(folder));

  if (found.length === 0 && thin.length === 0) console.log(`no folder over ${MAX_FILES} files or ${MAX_SUBDIRECTORIES} subdirectories among ${paths.length} files and ${directories.length} folders, and every subdirectory holds at least ${MIN_TS_FILES} .ts files`);
  else process.exitCode = 1;
}

if (import.meta.main) await main();
