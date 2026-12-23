import { expect, test } from "bun:test";
import { folderMessage, folderProblems } from "../../../../scripts/folder-limits.ts";

const files = (folder: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${folder}file${index}.ts`);
const folders = (parent: string, count: number): string[] => Array.from({ length: count }, (_, index) => `${parent}dir${index}/only.ts`);

test("a folder with exactly 10 files and 10 subdirectories is allowed", () => {
  expect(folderProblems([...files("", 10), ...folders("", 10)])).toEqual([]);
});

test("a folder with 11 files is reported with its counts", () => {
  expect(folderProblems(files("src/", 11))).toEqual([{ directory: "src", files: 11, subdirectories: 0 }]);
});

test("a folder with 11 subdirectories is reported with its counts", () => {
  expect(folderProblems(folders("src/", 11)).map((problem) => [problem.directory, problem.subdirectories])).toEqual([["src", 11]]);
});

test("the limit applies to every directory, recursively, not only the top level", () => {
  const deep = folderProblems(files("a/b/c/", 11));
  expect(deep).toEqual([{ directory: "a/b/c", files: 11, subdirectories: 0 }]);
});

test("a subdirectory counts once in its parent, however many files it holds", () => {
  expect(folderProblems(["a/x/1.ts", "a/x/2.ts", "a/x/3.ts", "a/y/4.ts"])).toEqual([]);
  const counts = folderProblems(["a/x/1.ts", "a/x/2.ts"], [], 0, 0).map((problem) => [problem.directory, problem.subdirectories]);
  expect(counts).toEqual([["", 1], ["a", 1], ["a/x", 0]]);
});

test("the message says what is over, why, and how to fix it", () => {
  const message = folderMessage({ directory: "src", files: 11, subdirectories: 2 });
  expect(message).toContain("\"src/\" holds 11 files and 2 subdirectories, where at most 10 files and 10 subdirectories are allowed");
  expect(message).toContain("Why:");
  expect(message).toContain("Fix:");
});

test("an empty folder counts toward its parent, so 11 empty folders are reported", () => {
  const empty = Array.from({ length: 11 }, (_, index) => `empty${index}`);
  expect(folderProblems([], empty).map((problem) => [problem.directory, problem.subdirectories])).toEqual([["", 11]]);
});
