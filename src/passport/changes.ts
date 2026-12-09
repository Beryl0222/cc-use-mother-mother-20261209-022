import { lex } from "../dossier/fields.js";
import type { Origin } from "../intake/volume.js";
import { passportForRead } from "./archive.js";
import type { Decision } from "./decision.js";

interface Citation {
  id: string;
  revision: number;
  origin: Origin;
}

interface Delta {
  id: string;
  activity: "added" | "removed" | "revised" | "new_origin";
  before: { revision: number; origin: Origin } | null;
  after: { revision: number; origin: Origin } | null;
}

function change(a: Citation | undefined, b: Citation | undefined): Delta | null {
  if (!a && !b) return null;
  if (a && b && a.revision===b.revision && a.origin.digest===b.origin.digest &&
    a.origin.file===b.origin.file && a.origin.offset===b.origin.offset) {
    return null;
  }
  const detail = (row: Citation | undefined)=>row ? { revision:row.revision,origin:row.origin } : null;
  return {
    id: (a ?? b)!.id,
    activity: !a ? "added" : !b ? "removed" :
      a.revision !== b.revision || a.origin.digest !== b.origin.digest ? "revised" : "new_origin",
    before: detail(a),
    after: detail(b),
  };
}

function delta(old: Citation[], incoming: Citation[]) {
  const before = new Map(old.map(row=>[row.id,row]));
  const after = new Map(incoming.map(row=>[row.id,row]));
  const ids = [...new Set([...before.keys(),...after.keys()])].sort(lex);
  return ids.flatMap(id=>{
    const found = change(before.get(id),after.get(id));
    return found ? [found] : [];
  });
}

function requireAssembly(result: Decision) {
  if (!result.assembly || result.approved!==true) {
    throw new Error("passport is missing its approved assembly");
  }
  return result.assembly;
}

export function compare(old: unknown, incoming: unknown) {
  const prior = passportForRead(old);
  const later = passportForRead(incoming);
  const previousDecision = prior.body.decision;
  const nextDecision = later.body.decision;
  if (prior.body.policy.programme!==later.body.policy.programme ||
    previousDecision.request.product!==nextDecision.request.product ||
    previousDecision.request.use!==nextDecision.request.use ||
    previousDecision.request.at>=nextDecision.request.at) {
    throw new Error("comparison requires successive issues for one product and use");
  }
  const before = requireAssembly(previousDecision);
  const after = requireAssembly(nextDecision);
  const fields = ["mass","bonded","recycledBasisPoints","bondedBasisPoints"] as const;
  const totals = fields.flatMap(field=>{
    const left = before.totals[field];
    const right = after.totals[field];
    return left===right ? [] : [{field,before:left,after:right}];
  });
  const authorities = {
    added:nextDecision.labs.filter(lab=>!previousDecision.labs.includes(lab)),
    removed:previousDecision.labs.filter(lab=>!nextDecision.labs.includes(lab)),
  };
  return {
    before: { issue:prior.body.issue, check:prior.seal, at:previousDecision.request.at },
    after: { issue:later.body.issue, check:later.seal, at:nextDecision.request.at },
    sameComposition: before.composition===after.composition,
    changes: {
      totals,
      parts: delta(before.parts,after.parts),
      materials: delta(before.materials,after.materials),
      samples: delta(previousDecision.samples,nextDecision.samples),
      authorities,
    },
  };
}
