import { createHash } from "node:crypto";
import { buildCatalog, type SourceStatus } from "../dossier/catalog.js";
import { code, digest, keys, lex, object } from "../dossier/fields.js";
import { readPolicy, type Policy } from "../dossier/model.js";
import type { Origin, Volume } from "../intake/volume.js";
import { decide, readRequest, type Decision } from "./decision.js";

export interface PassportBody {
  revision: 1;
  issue: string;
  policy: Policy;
  evidence: SourceStatus[];
  decision: Decision;
}

export interface Passport {
  body: PassportBody;
  seal: string;
}

export type Verification = {
  issue: string;
  identical: boolean;
  changed: string | null;
  expected: string;
  actual: string;
};

export function serial(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "["+value.map(serial).join(",")+"]";
  }
  if (value && typeof value === "object") {
    const row = value as Record<string,unknown>;
    return "{"+Object.keys(row).sort(lex)
      .map(key=>JSON.stringify(key)+":"+serial(row[key])).join(",")+"}";
  }
  throw new Error("archive contains an unsupported value");
}

export function seal(body: unknown): string {
  return createHash("sha256").update(serial(body)).digest("hex");
}

function materials(decision: Decision, sources: SourceStatus[]): SourceStatus[] {
  const filenames = new Set<string>();
  for (const row of decision.assembly!.parts) filenames.add(row.origin.file);
  for (const row of decision.assembly!.materials) filenames.add(row.origin.file);
  for (const row of decision.samples) filenames.add(row.origin.file);
  const evidence = sources.filter(row=>row.state==="accepted" && filenames.has(row.file));
  if (evidence.length !== filenames.size) throw new Error("evidence has no complete source");
  return evidence;
}

export function issue(policy: Policy, volumes: Volume[], decisionRequest: unknown, name: unknown): Passport {
  const request = readRequest(decisionRequest);
  const archiveName = code(name,"issue label");
  const data = buildCatalog(policy,volumes,request.at);
  const decision = decide(policy,data,request);
  if (!decision.approved) {
    throw new Error("passport denied: "+decision.reasons.join(", "));
  }
  const body: PassportBody = {
    revision:1, issue:archiveName, policy,
    decision, evidence:materials(decision,data.sources),
  };
  return { body, seal:seal(body) };
}

export function passportForRead(raw: unknown): Passport {
  const record = object(raw,"passport");
  keys(record,["body","seal"],"passport");
  const body = object(record.body,"passport body");
  keys(body,["revision","issue","policy","evidence","decision"],"passport body");
  const expected = digest(record.seal,"passport checksum");
  if (seal(body)!==expected || body.revision!==1 || !Array.isArray(body.evidence)) {
    throw new Error("broken or unsupported passport");
  }
  return { body:body as unknown as PassportBody,seal:expected };
}

function difference(expected: unknown, actual: unknown, path: string): string | null {
  if (expected===actual) return null;
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length!==actual.length) return path+".length";
    for (let i=0; i<expected.length; i++) {
      const change=difference(expected[i],actual[i],path+"["+i+"]");
      if (change) return change;
    }
    return null;
  }
  if (expected && actual && typeof expected==="object" && typeof actual==="object" &&
    !Array.isArray(expected) && !Array.isArray(actual)) {
    const a=expected as Record<string,unknown>;
    const b=actual as Record<string,unknown>;
    for (const key of [...new Set([...Object.keys(a),...Object.keys(b)])].sort(lex)) {
      const change=difference(a[key],b[key],path+"."+key);
      if (change) return change;
    }
    return null;
  }
  return path;
}

export function verify(raw: unknown, volumes: Volume[]): Verification {
  const stored = passportForRead(raw);
  const { body } = stored;
  const candidate = issue(readPolicy(body.policy),volumes,body.decision.request,body.issue);
  const changed = difference(candidate.body,stored.body,"body");
  return { issue:body.issue, identical:changed===null && candidate.seal===stored.seal,
    changed, expected:stored.seal, actual:candidate.seal };
}

export function origins(raw: unknown, target: string): Origin[] {
  const { body:{ decision } } = passportForRead(raw);
  const id = code(target,"origin identifier");
  const citations: Origin[] = [];
  for (const row of decision.assembly?.parts ?? []) if (row.id===id) citations.push(row.origin);
  for (const row of decision.assembly?.materials ?? []) if (row.id===id) citations.push(row.origin);
  for (const row of decision.samples) if (row.id===id) citations.push(row.origin);
  return citations;
}
