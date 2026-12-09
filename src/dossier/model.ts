import { Kind } from "../intake/frames.js";
import type { Item, Origin } from "../intake/volume.js";
import { appList, code, digest, integer, keys, lex, object, text, unique } from "./fields.js";

export type Role = "supplier" | "workshop" | "lab";
export type Connection = "clip" | "screw" | "adhesive";
export type Subject = "material" | "part" | "test";

export interface Revision {
  id: string;
  revision: number;
  name: string;
}

export interface Material extends Revision {
  kind: "material";
  group: string;
  recycled: number;
}

export interface Component {
  slot: string;
  part: string;
  quantity: number;
  connection: Connection;
}

export interface Part extends Revision {
  kind: "part";
  material: string | null;
  mass: number;
  components: Component[];
}

export interface Sample extends Revision {
  kind: "test";
  part: string;
  partRevision: number;
  composition: string;
  use: string;
  validFrom: number;
  validUntil: number;
  load: number;
  cycles: number;
}

export interface Withdrawal {
  kind: "withdraw";
  subject: Subject;
  id: string;
  revision: number;
  reason: string;
}

export type DossierRecord = Material | Part | Sample | Withdrawal;

export type Sourced<T extends DossierRecord = DossierRecord> = T & {
  origin: Origin;
  received: number;
};

export interface Use {
  id: string;
  labCount: number;
  minLoad: number;
  minCycles: number;
  minRecycled: number;
  maxMass: number;
  maxBonded: number;
}

export interface Policy {
  programme: string;
  suppliers: { id: string; role: Role }[];
  use: Use[];
}

function choice<T extends string>(value: unknown, subject: string, options: readonly T[]): T {
  const selected = options.find(option => option === value);
  if (!selected) throw new Error("unrecognized " + subject);
  return selected;
}

export function readPolicy(value: unknown): Policy {
  const row = object(value, "review policy");
  keys(row, ["programme", "suppliers", "use"], "review policy");
  const suppliers = appList(row.suppliers, "suppliers", 3, 80, item => {
    const data = object(item, "supplier");
    keys(data, ["id", "role"], "supplier");
    return {
      id: code(data.id, "issuer"),
      role: choice(data.role, "issuer role", ["supplier", "workshop", "lab"] as const),
    };
  });
  unique(suppliers.map(entry => entry.id), "suppliers");
  const labs = suppliers.filter(entry => entry.role === "lab").length;
  for (const role of ["supplier", "lab", "workshop"]) {
    if (!suppliers.some(entry => entry.role === role)) {
      throw new Error("policy lacks issuer role " + role);
    }
  }
  const use = appList(row.use, "uses", 1, 16, item => {
    const data = object(item, "use");
    keys(data, ["id", "labCount", "minLoad", "minCycles", "minRecycled", "maxMass", "maxBonded"], "use");
    return {
      id: code(data.id, "use"),
      labCount: integer(data.labCount, "laboratories", 1, labs),
      minLoad: integer(data.minLoad, "minimum sample load", 1),
      minCycles: integer(data.minCycles, "minimum sample cycles", 1),
      minRecycled: integer(data.minRecycled, "minimum recycled share", 0, 10000),
      maxMass: integer(data.maxMass, "maximum mass", 1, Number.MAX_SAFE_INTEGER),
      maxBonded: integer(data.maxBonded, "maximum permanently joined share", 0, 10000),
    };
  });
  unique(use.map(entry => entry.id), "uses");
  return {
    programme: code(row.programme, "programme"),
    suppliers: suppliers.sort((a,b) => lex(a.id,b.id)),
    use: use.sort((a,b) => lex(a.id,b.id)),
  };
}

function actualName(row: Record<string, unknown>): Revision {
  return {
    id: code(row.id, "record"),
    revision: integer(row.revision, "revision", 1, 10000),
    name: text(row.name, "name"),
  };
}

function readMaterial(raw: unknown): Material {
  const row = object(raw, "material");
  keys(row, ["id","revision","name","group","recycled"], "material");
  return {
    kind: "material",
    ...actualName(row),
    group: code(row.group, "material group"),
    recycled: integer(row.recycled, "recycled share", 0, 10000),
  };
}

function readPart(raw: unknown): Part {
  const row = object(raw, "part");
  keys(row, ["id","revision","name","material","mass","components"], "part");
  const material = row.material === null ? null : code(row.material, "direct material");
  const mass = integer(row.mass, "direct part mass", 0, 100_000_000);
  if ((material === null) !== (mass === 0)) {
    throw new Error("a mass contribution needs one direct material");
  }
  const components = appList(row.components, "slots", 0, 32, child => {
    const c = object(child, "slot");
    keys(c, ["slot", "part", "quantity", "connection"], "slot");
    return {
      slot: code(c.slot, "slot"),
      part: code(c.part, "child"),
      quantity: integer(c.quantity, "quantity", 1, 99),
      connection: choice(c.connection, "connection", ["clip","screw","adhesive"] as const),
    };
  });
  unique(components.map(child => child.slot),"slots");
  if (!components.length && material === null) {
    throw new Error("an empty part contributes no material");
  }
  return {
    kind: "part",
    ...actualName(row),
    material,
    mass,
    components: components.sort((a,b) => lex(a.slot,b.slot)),
  };
}

function readTest(raw: unknown): Sample {
  const row = object(raw, "sample");
  keys(row, ["id", "revision", "name", "part", "partRevision", "composition", "use", "validFrom", "validUntil", "load", "cycles"], "sample");
  const from = integer(row.validFrom, "start of sample validity", 0, 999999999);
  return {
    kind: "test",
    ...actualName(row),
    part: code(row.part, "tested part"),
    partRevision: integer(row.partRevision, "tested revision", 1, 10000),
    composition: digest(row.composition, "tested composition"),
    use: code(row.use, "tested use"),
    validFrom: from,
    validUntil: integer(row.validUntil, "end of sample validity", from + 1),
    load: integer(row.load, "tested load"),
    cycles: integer(row.cycles, "tested cycles"),
  };
}

function readWithdrawal(raw: unknown): Withdrawal {
  const row = object(raw, "withdrawal");
  keys(row, ["subject", "id", "revision", "reason"], "withdrawal");
  return {
    kind: "withdraw",
    subject: choice(row.subject, "withdrawal subject", ["material", "part", "test"] as const),
    id: code(row.id, "withdrawn record"),
    revision: integer(row.revision, "withdrawal revision", 1, 10000),
    reason: text(row.reason, "withdrawal reason"),
  };
}

export function record(item: Item): DossierRecord {
  switch (item.kind) {
    case Kind.Material: return readMaterial(item.value);
    case Kind.Part: return readPart(item.value);
    case Kind.Test: return readTest(item.value);
    case Kind.Withdraw: return readWithdrawal(item.value);
  }
}

export function subject(row: DossierRecord): Subject {
  return row.kind === "withdraw" ? row.subject : row.kind;
}

export function authorised(row: DossierRecord, role: Role): boolean {
  const type = subject(row);
  return (type === "material" && role === "supplier") ||
    (type === "part" && role === "workshop") ||
    (type === "test" && role === "lab");
}
