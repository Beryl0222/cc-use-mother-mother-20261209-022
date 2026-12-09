import type { Origin } from "../intake/volume.js";
import { AssemblyError, overview, type Overview } from "../dossier/assembly.js";
import type { Catalog } from "../dossier/catalog.js";
import { code, integer, keys, lex, object } from "../dossier/fields.js";
import type { Policy, Sourced, Sample, Use } from "../dossier/model.js";

export interface Request {
  product: string;
  use: string;
  at: number;
}

export function readRequest(input: unknown): Request {
  const row = object(input,"passport request");
  keys(row,["product","use","at"],"passport request");
  return {
    product: code(row.product,"product"),
    use: code(row.use,"intended use"),
    at: integer(row.at,"review time"),
  };
}

export type SampleResult = {
  id: string;
  supplier: string;
  revision: number;
  load: number;
  cycles: number;
  expires: number;
  status: "qualified" | "weak" | "outdated" | "wrong_composition";
  origin: Origin;
};

export interface Decision {
  request: Request;
  approved: boolean;
  assembly: Overview | null;
  criteria: Use;
  reasons: string[];
  labs: string[];
  samples: SampleResult[];
}

function sampleResult(row: Sourced<Sample>, current: Overview, at: number, use: Use): SampleResult {
  let status: SampleResult["status"] = "qualified";
  if (row.partRevision !== current.root.revision || row.composition !== current.composition) {
    status = "wrong_composition";
  } else if (row.validFrom > at || row.validUntil <= at) {
    status = "outdated";
  } else if (row.load < use.minLoad || row.cycles < use.minCycles) {
    status = "weak";
  }
  return {
    id:row.id,
    supplier:row.origin.supplier,
    revision:row.revision,
    load:row.load,
    cycles:row.cycles,
    expires:row.validUntil,
    status,
    origin:row.origin,
  };
}

function evaluate(catalog: Catalog, assembly: Overview, use: Use, at: number) {
  const samples = [...catalog.samples.values()]
    .filter(row=>row.part===assembly.root.id && row.use===use.id)
    .map(row=>sampleResult(row,assembly,at,use))
    .sort((a,b)=>lex(a.supplier,b.supplier) || lex(a.id,b.id));
  const reasons: string[] = [];
  const { mass,bonded,recycledWeighted } = assembly.totals;
  if (mass > use.maxMass) reasons.push("mass above use limit");
  if (BigInt(recycledWeighted) < BigInt(mass)*BigInt(use.minRecycled)) {
    reasons.push("verified recycled share below use limit");
  }
  if (BigInt(bonded)*10000n > BigInt(mass)*BigInt(use.maxBonded)) {
    reasons.push("permanently connected mass above use limit");
  }
  const labs = [...new Set(samples.filter(row=>row.status==="qualified").map(row=>row.supplier))];
  if (labs.length < use.labCount) reasons.push("too few independent passing laboratories");
  const weak = samples.some(row=>row.status==="weak");
  if (weak) reasons.push("applicable sample disagrees with use criteria");
  return { reasons, labs, samples };
}

export function decide(policy: Policy, catalog: Catalog, request: Request): Decision {
  if (request.at !== catalog.cutoff) throw new Error("catalogue cutoff does not match request");
  const criteria = policy.use.find(row=>row.id===request.use);
  if (!criteria) throw new Error("unknown intended use: "+request.use);
  let assembly: Overview;
  try {
    assembly = overview(catalog,request.product);
  } catch (error) {
    if (!(error instanceof AssemblyError)) throw error;
    return {
      request,
      approved:false,
      assembly:null,
      criteria,
      reasons:[error.message],
      labs:[],
      samples:[],
    };
  }
  const results = evaluate(catalog,assembly,criteria,request.at);
  return {
    request,
    approved:results.reasons.length===0,
    assembly,
    criteria,
    ...results,
  };
}
