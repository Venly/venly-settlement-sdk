import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { compare } from "../scripts/check-contract-drift.mjs";
import { render } from "../scripts/build-contract.mjs";

const document = (over = {}) => ({
  paths: {
    "/things/{id}": {
      get: { responses: { 200: { content: { "application/json": { schema: { type: "object", properties: { result: { type: "object", properties: { id: { type: "string" }, status: { type: "string", enum: ["A", "B"] }, ...over.fields } } } } } } } } },
      post: { requestBody: { content: { "application/json": { schema: { type: "object", required: over.required ?? [], properties: { amount: { type: over.amount ?? "number" }, ...over.input } } } } }, responses: { 204: {} } },
    },
    ...over.paths,
  },
});

test("drift: what breaks callers is told apart from what only adds", () => {
  const base = document();
  assert.deepEqual(compare(base, document()), { breaking: [], additive: [] });
  const changed = (over) => compare(base, document(over));
  assert.equal(changed({ amount: "string" }).breaking.length, 1, "a changed type breaks");
  assert.equal(changed({ required: ["amount"] }).breaking.length, 1, "a field that became required breaks");
  assert.equal(changed({ input: { note: { type: "string" } }, required: ["note"] }).breaking.length, 1, "a new required field breaks");
  assert.deepEqual(changed({ input: { note: { type: "string" } } }).breaking, []);
  assert.deepEqual(changed({ fields: { extra: { type: "string" } } }).breaking, []);
  assert.equal(changed({ fields: { status: { type: "string", enum: ["A", "B", "C"] } } }).additive.length, 1, "a new status is reported");
  assert.equal(changed({ paths: { "/other": { get: { responses: { 204: {} } } } } }).additive.length, 1);
  const must = (required) => ({ paths: { "/m": { get: { responses: { 200: { content: { "application/json": { schema: { type: "object", required, properties: { id: { type: "string" } } } } } } } } } } });
  assert.equal(compare(document(must(["id"])), document(must([]))).breaking.length, 1, "a field that can now be missing breaks");
  const query = (schema, required = false) => ({ paths: { "/list/{id}": { get: { parameters: [{ name: "q", in: "query", required, schema }], responses: { 204: {} } } } } });
  const listed = (over) => compare(document(query({ type: "string" })), document(over));
  assert.equal(listed(query({ type: "integer" })).breaking.length, 1, "a parameter that changed type breaks");
  assert.equal(listed(query({ type: "string" }, true)).breaking.length, 1, "a parameter that became required breaks");
  const renamed = { paths: { "/list/{other}": query({ type: "string" }).paths["/list/{id}"] } };
  assert.equal(listed(renamed).breaking.length, 1, "a renamed path parameter breaks the scope checks");
  const without = document({ paths: { "/list/{id}": { get: { responses: { 204: {} } } } } });
  assert.equal(compare(without, document(query({ type: "string" }, true))).breaking.length, 1, "a new required parameter breaks");
  assert.equal(compare(without, document(query({ type: "string" }))).breaking.length, 0);
  assert.equal(compare(document({ paths: { "/other": { get: { responses: { 204: {} } } } } }), base).breaking.length, 1, "a removed operation breaks");
});

test("generated files are what the vendored contract generates", async () => {
  for (const api of ["finance", "fundflow"]) {
    for (const [path, content] of Object.entries(await render(api))) {
      assert.equal(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), content, `${path} is stale; run npm run generate`);
    }
  }
});

test("the vendored contract carries nothing from a management plane", () => {
  const text = readFileSync(new URL("../specs/finance.yaml", import.meta.url), "utf8") + readFileSync(new URL("../specs/fundflow.yaml", import.meta.url), "utf8");
  assert.doesNotMatch(text, /\/management\//);
  execFileSync("node", [new URL("../scripts/check-no-local-paths.mjs", import.meta.url).pathname]);
});
