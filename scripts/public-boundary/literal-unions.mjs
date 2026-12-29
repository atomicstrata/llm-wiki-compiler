/**
 * @file scripts/public-boundary/literal-unions.mjs
 * @description The shape check's named LITERAL-UNION POLICIES
 * (`surface.shapePolicies.outputLiteralUnions` in the boundary manifest).
 *
 * A union of string literals that only the library produces, such as a list of
 * warning codes, cannot gain a code without the forward probe failing on every
 * type that holds it: a caller may handle each baseline code exhaustively. A
 * policy records that the owner accepted exactly one such change. It is
 * `{ declaration: { module, name }, reason, addedLiterals, affects }`, and it
 * applies only when both trees declare the name once in that module as a union of
 * nothing but distinct string literals, and the candidate's union is the
 * baseline's plus exactly the listed literals. Any other difference (a second
 * code, a removed code, another kind of member) REJECTS the policy, which is a
 * finding, and the comparison then runs without it.
 *
 * An applied policy replaces the candidate's union by the baseline's in the
 * text the comparison reads, and nowhere else. Every probe still runs, so any
 * other change of a type that holds the union is reported as before.
 *
 * `affects` lists, as `facade:name`, every public export the new literal
 * reaches. The shape check also compares the trees without the replacement and
 * fails on an export that is not listed, so a new use of the union, such as a
 * function that takes a handler per code, is not accepted with it. That holds
 * for one policy at a time, so a second one rejects both. LIMIT: within
 * a listed export, the policy does not tell an output use from an input use.
 */

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { hasExactKeys, isText } from "./shape-policies.mjs";

const ts = createRequire(import.meta.url)("typescript");

/** Whether a policy names one declaration: a module, by its plain relative path, and a name in it. */
const namesDeclaration = (declaration) => hasExactKeys(declaration, "module,name") && isText(declaration.module)
  && path.posix.normalize(declaration.module) === declaration.module && isText(declaration.name);

/** Whether `value` is a non-empty list of distinct, non-empty strings. */
const isTextList = (value) => Array.isArray(value) && value.length > 0 && value.every(isText) && new Set(value).size === value.length;

/** Why a policy's own shape is invalid, or null when it is well formed. */
function shapeProblem(policy) {
  if (!hasExactKeys(policy, "addedLiterals,affects,declaration,reason")) return "a policy must have exactly declaration, reason, addedLiterals and affects";
  if (!namesDeclaration(policy.declaration)) return "declaration must be exactly { module, name }, with a plain relative module path";
  if (!isText(policy.reason)) return "reason must be a non-empty string";
  if (!isTextList(policy.addedLiterals)) return "addedLiterals must be a non-empty list of distinct strings";
  return isTextList(policy.affects) ? null : "affects must be a non-empty list of distinct exports";
}

/** The policy's identity within the manifest. */
const keyOf = (policy) => `${policy?.declaration?.module}:${policy?.declaration?.name}`;

/** The string literals of a union, or null when any member is something else or appears twice. */
function literalsOf(type) {
  const members = ts.isUnionTypeNode(type) ? type.types : [type];
  if (!members.every((member) => ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal))) return null;
  const values = new Set(members.map((member) => member.literal.text));
  return values.size === members.length ? values : null;
}

/** The one string-literal union a tree declares for a policy, with its place in the text, or null. */
function unionOf(root, { module, name }) {
  const file = path.join(root, module);
  if (!existsSync(file)) return null;
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
  const named = source.statements.filter((statement) => statement.name?.text === name);
  if (named.length !== 1 || !ts.isTypeAliasDeclaration(named[0]) || named[0].typeParameters !== undefined) return null;
  const { type } = named[0];
  const literals = literalsOf(type);
  return literals === null ? null : { literals, start: type.getStart(source), end: type.getEnd() };
}

/** Why the candidate's union is not the baseline's plus exactly the listed literals, or null. */
function additionProblem(baseline, candidate, added) {
  if (baseline === null || candidate === null) return "both trees must declare the name once, as a union of distinct string literals";
  const removed = [...baseline].filter((literal) => !candidate.has(literal));
  if (removed.length > 0) return `the candidate removes ${removed.join(", ")}`;
  const gained = [...candidate].filter((literal) => !baseline.has(literal)).sort();
  return gained.length === added.length && gained.every((literal) => added.includes(literal)) ? null : `the candidate adds ${gained.join(", ") || "nothing"}, not exactly ${added.join(", ")}`;
}

/** One policy bound to the two trees: its replacement, or why it is rejected. */
function bind(policy, isOnly, root, baselineDir) {
  const malformed = shapeProblem(policy) ?? (isOnly ? null : "only one policy at a time: the check cannot tell which one reaches an export");
  if (malformed !== null) return { problem: malformed };
  const baseline = unionOf(baselineDir, policy.declaration);
  const candidate = unionOf(root, policy.declaration);
  const problem = additionProblem(baseline?.literals ?? null, candidate?.literals ?? null, policy.addedLiterals);
  if (problem !== null) return { problem };
  return { problem, edit: { start: candidate.start, end: candidate.end, text: [...baseline.literals].map((literal) => JSON.stringify(literal)).join(" | ") } };
}

/**
 * Bind every literal-union policy to the two trees.
 *
 * @returns `edits` per candidate module, the keys of the `applied` policies,
 *   the exports they say they `affect`, and the `rejected` ones as
 *   `{ policy, reason }`.
 */
export function bindLiteralUnions(policies, root, baselineDir) {
  const edits = new Map();
  const applied = [];
  const affected = new Set();
  const rejected = [];
  for (const policy of policies) {
    const key = keyOf(policy);
    const { problem, edit } = bind(policy, policies.length === 1, root, baselineDir);
    if (problem !== null) { rejected.push({ policy: key, reason: problem }); continue; }
    edits.set(policy.declaration.module, [...(edits.get(policy.declaration.module) ?? []), edit]);
    applied.push(key);
    for (const name of policy.affects) affected.add(name);
  }
  return { edits, applied, affected, rejected };
}

/** `text` with the bound edits of its module made, last one first so that places stay right. */
export function withBaselineUnions(text, edits) {
  return [...edits].sort((left, right) => right.start - left.start)
    .reduce((edited, { start, end, text: replacement }) => edited.slice(0, start) + replacement + edited.slice(end), text);
}
