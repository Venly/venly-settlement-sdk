// A small JSON-schema checker and example builder over the composed contract.
// Enough of the language for this API: $ref, allOf, oneOf, enum, required,
// types, arrays, additionalProperties. Unknown properties are errors, because a
// mock that invents a field teaches integrators to rely on it.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { resolver } from "../scripts/build-contract.mjs";

export function contract(api) {
  const spec = parse(readFileSync(new URL(`../specs/${api}.yaml`, import.meta.url), "utf8"), { maxAliasCount: -1 });
  const { deref, shape } = resolver(spec);
  const operations = {};
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const [verb, op] of Object.entries(item)) {
      if (op.operationId) operations[op.operationId] = { path, verb, op };
    }
  }
  const success = (op) => {
    const [code, response] = Object.entries(op.responses).find(([c]) => /^2/.test(c));
    const content = deref(response).content ?? {};
    return { status: Number(code), schema: (content["application/json"] ?? content["*/*"])?.schema };
  };
  const request = (op) => {
    const content = deref(op.requestBody)?.content ?? {};
    return (content["application/json"] ?? content["*/*"])?.schema;
  };

  /** Lists every way `value` breaks `schema`. */
  function problems(schema, value, at = "$") {
    const node = deref(schema);
    if (!node || value === undefined) return [];
    if (value === null) return node.nullable || node.type?.includes?.("null") ? [] : [`${at} is null`];
    const alternatives = node.oneOf ?? node.anyOf;
    if (alternatives) {
      const found = alternatives.map((s) => problems(s, value, at));
      return found.some((p) => p.length === 0) ? [] : found[0];
    }
    if (node.enum && !node.enum.includes(value)) return [`${at} is ${JSON.stringify(value)}, not one of ${node.enum}`];
    const merged = shape(node);
    const type = merged.type ?? (Object.keys(merged.properties).length ? "object" : undefined);
    if (type === "array") {
      if (!Array.isArray(value)) return [`${at} is not an array`];
      return value.flatMap((v, i) => problems(merged.items, v, `${at}[${i}]`));
    }
    if (type === "object") {
      if (typeof value !== "object" || Array.isArray(value)) return [`${at} is not an object`];
      const known = merged.properties;
      return [
        ...merged.required.filter((k) => value[k] === undefined).map((k) => `${at}.${k} is missing`),
        ...Object.entries(value).flatMap(([k, v]) =>
          known[k] ? problems(known[k], v, `${at}.${k}`) : node.additionalProperties || !Object.keys(known).length ? [] : [`${at}.${k} is not in the contract`],
        ),
      ];
    }
    const actual = typeof value;
    if (type === "integer" || type === "number") return actual === "number" ? [] : [`${at} is a ${actual}, not a ${type}`];
    if (type === "string" || type === "boolean") return actual === type ? [] : [`${at} is a ${actual}, not a ${type}`];
    return [];
  }

  /** A minimal valid value: every property filled, first enum member, published examples preferred. */
  function example(schema, depth = 0) {
    const node = deref(schema);
    if (!node || depth > 7) return undefined;
    if (node.oneOf ?? node.anyOf) return example((node.oneOf ?? node.anyOf)[0], depth);
    if (node.enum) return node.enum[0];
    const merged = shape(node);
    const type = merged.type ?? (Object.keys(merged.properties).length ? "object" : undefined);
    if (type === "array") return [example(merged.items, depth + 1)];
    if (type === "object") {
      return Object.fromEntries(Object.entries(merged.properties).map(([k, v]) => [k, example(v, depth + 1)]));
    }
    if (type === "integer") return 1;
    if (type === "number") return 1.5;
    if (type === "boolean") return true;
    if (node.format === "uuid") return "3fa85f64-5717-4562-b3fc-2c963f66afa6";
    if (node.format === "date-time") return "2026-01-01T00:00:00Z";
    return typeof node.example === "string" ? node.example : "text";
  }

  return { spec, operations, success, request, problems, example, deref };
}
