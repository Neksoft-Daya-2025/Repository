import assert from "node:assert/strict";
import { test } from "node:test";
import { filterRepositoryFiles } from "./repository-filters";

const files = [
  { originalName: "Contract.PDF", classification: "CONFIDENTIAL", department: { id: "legal" }, currentVersion: { scanStatus: "CLEAN" } },
  { originalName: "Budget.xlsx", classification: "INTERNAL", department: { id: "finance" }, currentVersion: { scanStatus: "PENDING" } },
  { originalName: "Notes.pdf", classification: "INTERNAL", department: null, currentVersion: null }
];
const empty = { departmentId: "", classification: "", scanStatus: "", extension: "" };

test("classification and scan filters work without a search term", () => {
  assert.deepEqual(filterRepositoryFiles(files, { ...empty, classification: "INTERNAL", scanStatus: "PENDING" }), [files[1]]);
});
test("extension accepts a dot, whitespace and mixed case", () => {
  assert.deepEqual(filterRepositoryFiles(files, { ...empty, extension: " .PDF " }), [files[0], files[2]]);
});
test("all selected filters combine, including department", () => {
  assert.deepEqual(filterRepositoryFiles(files, { departmentId: "legal", classification: "CONFIDENTIAL", scanStatus: "CLEAN", extension: "pdf" }), [files[0]]);
  assert.deepEqual(filterRepositoryFiles(files, { ...empty, departmentId: "legal", scanStatus: "PENDING" }), []);
});
test("clearing filters restores files including missing version or department", () => {
  assert.deepEqual(filterRepositoryFiles(files, empty), files);
});
