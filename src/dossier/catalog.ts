import type { Origin, Volume } from "../intake/volume.js";
import { lex } from "./fields.js";
import { authorised, record, subject, type DossierRecord, type Material, type Part, type Policy,
  type Sample, type Sourced, type Subject } from "./model.js";

export type IntakeState = "accepted" | "incomplete" | "duplicate" | "conflict" | "unregistered";

export interface SourceStatus {
  file: string;
  received: number | null;
  supplier: string | null;
  volume: string | null;
  sha256: string;
  state: IntakeState;
  problems: Volume["problems"];
}

export type OutcomeState = "registered" | "replaced" | "withdrawn" | "invalid" | "unauthorised" |
  "revision_gap" | "conflict" | "wrong_owner" | "ignored" | "duplicate";

export interface Outcome {
  id: string | null;
  subject: Subject | null;
  revision: number | null;
  state: OutcomeState;
  detail?: string;
  prior?: Origin;
  origin: Origin;
}

export interface Catalog {
  cutoff: number;
  materials: Map<string,Sourced<Material>>;
  parts: Map<string,Sourced<Part>>;
  samples: Map<string,Sourced<Sample>>;
  sources: SourceStatus[];
  outcomes: Outcome[];
}

function intake(policy: Policy, volumes: Volume[], cutoff: number) {
  const seen = new Set<string>();
  const rows: SourceStatus[] = [];
  const groups = new Map<string, { file: Volume; status: SourceStatus }[]>();
  for (const file of volumes.slice().sort((a,b) => lex(a.file,b.file))) {
    if (seen.has(file.file)) throw new Error("source labels must be unique");
    seen.add(file.file);
    const head = file.header;
    if (head && head.received > cutoff) continue;
    const status: SourceStatus = {
      file: file.file,
      received: head?.received ?? null,
      supplier: head?.supplier ?? null,
      volume: head?.volume ?? null,
      sha256: file.sha256,
      state: "incomplete",
      problems: file.problems,
    };
    rows.push(status);
    if (!head || !file.complete) continue;
    if (!policy.suppliers.some(row => row.id === head.supplier)) {
      status.state = "unregistered";
      continue;
    }
    const key = head.supplier + "/" + head.volume;
    const group = groups.get(key) ?? [];
    group.push({ file, status });
    groups.set(key,group);
  }
  const accepted = [];
  for (const group of groups.values()) {
    if (group.some(row => row.file.sha256 !== group[0].file.sha256)) {
      for (const row of group) row.status.state = "conflict";
      continue;
    }
    const [original, ...copies] = group;
    original.status.state = "accepted";
    for (const copy of copies) copy.status.state = "duplicate";
    accepted.push(original.file);
  }
  return { rows, accepted };
}

function readyRecords(policy: Policy, files: Volume[]) {
  const outcomes: Outcome[] = [];
  const records: Sourced[] = [];
  const roles = new Map(policy.suppliers.map(row => [row.id, row.role]));
  for (const file of files) {
    for (const item of file.items) {
      let decoded: DossierRecord;
      try {
        decoded = record(item);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        outcomes.push({ id:null, subject:null, revision:null, state:"invalid", origin:item.origin, detail:error.message });
        continue;
      }
      if (!authorised(decoded,roles.get(item.origin.supplier)!)) {
        outcomes.push({ id:decoded.id, subject:subject(decoded), revision:decoded.revision,
          state:"unauthorised", origin:item.origin, detail:"issuer lacks authority for this record" });
        continue;
      }
      records.push({ ...decoded, origin:item.origin, received:file.header!.received });
    }
  }
  records.sort((a,b) => a.received - b.received || a.revision - b.revision ||
    lex(a.origin.supplier,b.origin.supplier) || lex(a.origin.file,b.origin.file) || a.origin.offset - b.origin.offset);
  return { outcomes, records };
}

function key(value: Sourced) {
  return [subject(value), value.id].join("/");
}

interface Current {
  revision: number;
  owner: string;
  value: Sourced | null;
  origin: Origin;
}

class RevisionBook {
  private readonly current = new Map<string,Current>();

  constructor(private readonly simultaneous: ReadonlyMap<string,Set<string>>) {}

  apply(row: Sourced): Outcome {
    const item = key(row);
    const old = this.current.get(item);
    const summary = {
      id: row.id,
      subject: subject(row),
      revision: row.revision,
      origin: row.origin,
      ...(old ? { prior: old.origin } : {}),
    };
    const atVersion = this.simultaneous.get([row.received,item,row.revision].join("/"))!;
    if (old && old.owner !== row.origin.supplier) {
      return { ...summary, state:"wrong_owner" };
    }
    if (atVersion.size > 1) {
      return { ...summary, state:"conflict" };
    }
    if (old && row.revision <= old.revision) {
      const repeat = row.revision === old.revision && row.origin.digest === old.origin.digest;
      return { ...summary, state:repeat ? "duplicate" : "ignored" };
    }
    if (row.revision !== (old?.revision ?? 0) + 1) {
      return { ...summary, state:"revision_gap" };
    }
    if (row.kind === "withdraw" && !old?.value) {
      return { ...summary, state:"ignored", detail:"no active record to withdraw" };
    }
    const value = row.kind === "withdraw" ? null : row;
    this.current.set(item,{ revision:row.revision, owner:row.origin.supplier, value, origin:row.origin });
    return { ...summary, state:value ? (old ? "replaced" : "registered") : "withdrawn" };
  }

  export() {
    const materials = new Map<string,Sourced<Material>>();
    const parts = new Map<string,Sourced<Part>>();
    const samples = new Map<string,Sourced<Sample>>();
    for (const row of this.current.values()) {
      const value = row.value;
      if (value?.kind === "material") materials.set(value.id,value);
      if (value?.kind === "part") parts.set(value.id,value);
      if (value?.kind === "test") samples.set(value.id,value);
    }
    return { materials, parts, samples };
  }
}

export function buildCatalog(policy: Policy, volumes: Volume[], cutoff: number): Catalog {
  const { accepted, rows } = intake(policy,volumes,cutoff);
  const { outcomes, records } = readyRecords(policy,accepted);
  const simultaneous = new Map<string,Set<string>>();
  for (const row of records) {
    const version = [row.received,key(row),row.revision].join("/");
    const seen = simultaneous.get(version) ?? new Set();
    seen.add(row.origin.supplier + "/" + row.origin.digest);
    simultaneous.set(version,seen);
  }
  const book = new RevisionBook(simultaneous);
  for (const row of records) outcomes.push(book.apply(row));
  return {
    cutoff,
    ...book.export(),
    sources: rows,
    outcomes,
  };
}
