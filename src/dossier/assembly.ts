import { createHash } from "node:crypto";
import type { Origin } from "../intake/volume.js";
import type { Catalog } from "./catalog.js";
import { lex } from "./fields.js";
import type { Component, Material, Part, Sourced } from "./model.js";

const MAX_DEPTH = 32;
const MAX_PARTS = 2048;
const MAX_WEIGHT = BigInt(Number.MAX_SAFE_INTEGER);

export class AssemblyError extends Error {
  constructor(readonly reason: string, readonly slots: readonly string[], readonly id: string) {
    super(reason + " " + id + (slots.length ? " at " + slots.join("/") : ""));
    this.name = "AssemblyError";
  }
}

interface Weight {
  mass: bigint;
  bonded: bigint;
  recycled: bigint;
}

interface SubPart {
  edge: Component;
  record: Assembly;
}

interface Assembly {
  part: Sourced<Part>;
  direct: Sourced<Material> | null;
  total: Weight;
  materials: Map<string,Weight>;
  children: SubPart[];
  signature: string;
  depth: number;
}

function empty(): Weight {
  return { mass:0n, bonded:0n, recycled:0n };
}

function add(previous: Weight, incoming: Weight, count = 1, bond = false): Weight {
  const quantity = BigInt(count);
  return {
    mass: previous.mass + incoming.mass * quantity,
    bonded: previous.bonded + (bond ? incoming.mass : incoming.bonded) * quantity,
    recycled: previous.recycled + incoming.recycled * quantity,
  };
}

function weight(mass: number, recycled: number): Weight {
  const grams = BigInt(mass);
  return { mass:grams, bonded:0n, recycled:grams * BigInt(recycled) };
}

function identity(part: Sourced<Part>, material: Sourced<Material> | null, children: SubPart[]) {
  const description = [
    part.id, part.revision, part.mass,
    material ? [material.id, material.revision, material.group, material.recycled] : null,
    children.map(child => [child.edge.slot,child.edge.quantity,child.edge.connection,child.record.signature]),
  ];
  return createHash("sha256").update(JSON.stringify(description)).digest("hex");
}

class AssemblyReader {
  private readonly memo = new Map<string,Assembly>();
  private readonly active = new Set<string>();

  constructor(private readonly catalog: Catalog) {}

  load(id: string, path: string[]): Assembly {
    if (path.length > MAX_DEPTH) throw new AssemblyError("assembly too deep", path, id);
    if (this.active.has(id)) throw new AssemblyError("cyclic assembly", path, id);
    const cached = this.memo.get(id);
    if (cached) {
      if (cached.depth + path.length > MAX_DEPTH) {
        throw new AssemblyError("assembly too deep", path, id);
      }
      return cached;
    }
    if (this.memo.size + this.active.size >= MAX_PARTS) {
      throw new AssemblyError("too many different parts", path, id);
    }
    const part = this.catalog.parts.get(id);
    if (!part) throw new AssemblyError("missing part", path, id);
    const direct = part.material ? this.catalog.materials.get(part.material) ?? null : null;
    if (part.material && !direct) throw new AssemblyError("missing material", path, part.material);
    this.active.add(id);
    try {
      const children = part.components.map(edge => ({ edge, record:this.load(edge.part,[...path,edge.slot]) }));
      const result = this.fold(part,direct,children,path);
      this.memo.set(id,result);
      return result;
    } finally {
      this.active.delete(id);
    }
  }

  private fold(part: Sourced<Part>, direct: Sourced<Material> | null, children: SubPart[], path: string[]) {
    const materials = new Map<string,Weight>();
    let total = empty();
    if (direct) {
      total = weight(part.mass,direct.recycled);
      materials.set(direct.id,total);
    }
    for (const { edge, record } of children) {
      const bonded = edge.connection === "adhesive";
      total = add(total,record.total,edge.quantity,bonded);
      if (total.mass > MAX_WEIGHT) {
        throw new AssemblyError("assembly exceeds weight limit", [...path,edge.slot],part.id);
      }
      for (const [id, numbers] of record.materials) {
        materials.set(id,add(materials.get(id) ?? empty(),numbers,edge.quantity,bonded));
      }
    }
    return {
      part,
      direct,
      total,
      materials,
      children,
      depth: children.reduce((depth, row) => Math.max(depth, row.record.depth + 1), 0),
      signature: identity(part,direct,children),
    };
  }
}

function metric(item: Weight) {
  return {
    mass: Number(item.mass),
    bonded: Number(item.bonded),
    recycledWeighted: item.recycled.toString(),
    recycledBasisPoints: Number(item.recycled / item.mass),
    bondedBasisPoints: Number(item.bonded * 10000n / item.mass),
  };
}

export interface Overview {
  root: { id: string; revision: number; name: string; origin: Origin };
  composition: string;
  totals: ReturnType<typeof metric>;
  materials: { id: string; group: string; revision: number; origin: Origin; totals: ReturnType<typeof metric> }[];
  parts: { id: string; revision: number; origin: Origin }[];
  firstLevel: { slot: string; quantity: number; part: string; connection: Component["connection"]; mass: number }[];
}

function collect(root: Assembly) {
  const values = new Map<string,Assembly>();
  const queue = [root];
  while (queue.length) {
    const node = queue.pop()!;
    if (values.has(node.part.id)) continue;
    values.set(node.part.id,node);
    for (const kid of node.children) queue.push(kid.record);
  }
  return [...values.values()].sort((a,b) => lex(a.part.id,b.part.id));
}

export function overview(catalog: Catalog, product: string): Overview {
  const root = new AssemblyReader(catalog).load(product,[]);
  const source = root.part;
  return {
    root: { id:source.id, revision:source.revision, name:source.name, origin:source.origin },
    composition: root.signature,
    totals: metric(root.total),
    materials: [...root.materials].sort(([a],[b])=>lex(a,b)).map(([id, row]) => {
      const material = catalog.materials.get(id)!;
      return { id, group:material.group, revision:material.revision, origin:material.origin, totals:metric(row) };
    }),
    parts: collect(root).map(({part})=>({ id:part.id,revision:part.revision,origin:part.origin })),
    firstLevel: root.children.map(({edge,record})=>({ slot:edge.slot, quantity:edge.quantity,
      part:edge.part, connection:edge.connection, mass:Number(record.total.mass)*edge.quantity })),
  };
}

export function recoveryPath(catalog: Catalog, product: string, slots: string[]) {
  let current = new AssemblyReader(catalog).load(product,[]);
  const steps: { slot: string; from: string; to: string; connection: Component["connection"]; origin: Origin }[] = [];
  for (const slot of slots) {
    const next = current.children.find(row=>row.edge.slot===slot);
    if (!next) {
      throw new AssemblyError("unknown recovery slot", steps.map(step=>step.slot), slot);
    }
    steps.push({ slot, from:current.part.id, to:next.record.part.id,
      connection:next.edge.connection, origin:current.part.origin });
    current = next.record;
  }
  return {
    part: current.part.id,
    revision: current.part.revision,
    accessible: steps.every(step=>step.connection!=="adhesive"),
    firstBarrier: steps.find(step=>step.connection==="adhesive")?.slot ?? null,
    steps,
    mass: Number(current.total.mass),
    origin: current.part.origin,
  };
}
