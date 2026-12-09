import assert from "node:assert/strict";
import { test } from "node:test";
import { Kind } from "../src/intake/frames.js";
import { overview, recoveryPath } from "../src/dossier/assembly.js";
import { buildCatalog } from "../src/dossier/catalog.js";
import { readPolicy } from "../src/dossier/model.js";
import { base, bytes, materials, parts, policy, read, withKind } from "./reference.js";

test("receipt cutoff and per-role permissions determine the current dossier", () => {
  const {volumes} = base();
  const first = buildCatalog(policy,volumes,22);
  assert.deepEqual([...first.samples.keys()],["SampleA"]);
  assert.equal(first.sources.some(row=>row.file==="originalLabB"),false);
  const invalid = read("wrongRole",bytes("LaboratoryA","WrongRole",25,materials()));
  const claim = buildCatalog(policy,[...volumes,invalid],40);
  assert.deepEqual([...claim.samples.keys()],["SampleA","SampleB"]);
  assert.equal(claim.outcomes.filter(row=>row.state==="unauthorised").length,3);
  assert.equal(claim.materials.get("Metal")?.origin.supplier,"Depot");
  assert.throws(()=>buildCatalog(policy,[volumes[0],volumes[0]],40),/unique/);
});

test("copies, competing volumes, and incomplete transfer are isolated", () => {
  const {volumes,data} = base();
  const copy = read("zCopy",data[0].bytes,3);
  const accepted = buildCatalog(policy,[copy,...volumes],40);
  assert.equal(accepted.sources.find(row=>row.file==="zCopy")?.state,"duplicate");
  assert.equal(accepted.materials.get("Metal")?.origin.file,"originalMat");
  const changed = read("zChange",bytes("Depot","Materials",10,[materials()[0]]),1);
  const invalid = read("openLate",data[1].bytes.subarray(0,-1));
  const rejected = buildCatalog(policy,[...volumes,changed,invalid],40);
  assert.equal(rejected.materials.size,0);
  assert.equal(rejected.parts.size,4);
  assert.equal(rejected.sources.filter(row=>row.state==="conflict").length,2);
  assert.ok(rejected.sources.find(row=>row.file==="openLate")?.problems.length);
  assert.throws(()=>overview(rejected,"Stand"),/missing material/);
});

test("revisions, withdrawals and reinstatement affect only reviews at their cutoff", () => {
  const {volumes} = base();
  const origins = [
    read("blocked",bytes("Depot","BadOrder",25,[withKind(Kind.Material,{
      id:"Metal",revision:3,name:"抢先传来的版",group:"metal",recycled:3000,
    })])),
    read("withdrawn",bytes("Depot","Withdrawn",30,[withKind(Kind.Withdraw,{
      id:"Metal",revision:2,subject:"material",reason:"成分勘误",
    })])),
    read("reinstated",bytes("Depot","Restored",31,[withKind(Kind.Material,{
      id:"Metal",revision:3,name:"订正后铝材",group:"metal",recycled:9000,
    })])),
  ];
  const full = [...volumes,...origins];
  const old = buildCatalog(policy,full,26);
  assert.equal(old.materials.get("Metal")?.revision,1);
  assert.equal(old.outcomes.find(row=>row.origin.file==="blocked")?.state,"revision_gap");
  const halted = buildCatalog(policy,full,30);
  assert.equal(halted.materials.has("Metal"),false);
  assert.equal(halted.outcomes.find(row=>row.origin.file==="withdrawn")?.prior?.file,"originalMat");
  const fixed = buildCatalog(policy,full,31);
  assert.equal(fixed.materials.get("Metal")?.revision,3);
  assert.equal(fixed.outcomes.find(row=>row.origin.file==="reinstated")?.prior?.file,"withdrawn");
  assert.equal(overview(old,"Stand").totals.recycledBasisPoints,6600);
  assert.equal(overview(fixed,"Stand").totals.recycledBasisPoints,7300);
  assert.notEqual(overview(old,"Stand").composition,overview(fixed,"Stand").composition);
});

test("two versions in the same receipt minute cannot win by filename or arrival order", () => {
  const {volumes} = base();
  const extra = (label: string, recycled: number)=>read(label,bytes("Depot",label,27,[
    withKind(Kind.Material,{id:"Metal",revision:2,name:"成分更新",group:"metal",recycled}),
  ]));
  const wet = extra("Wet",7700);
  const dry = extra("Dry",8000);
  const first = buildCatalog(policy,[...volumes,wet,dry],40);
  const second = buildCatalog(policy,[dry,wet,...volumes],40);
  assert.deepEqual(first,second);
  assert.equal(first.materials.get("Metal")?.revision,1);
  assert.equal(first.outcomes.filter(row=>row.state==="conflict").length,2);
  const repeated = buildCatalog(policy,[...volumes,wet,extra("Mirror",7700)],40);
  assert.equal(repeated.outcomes.filter(row=>row.state==="duplicate").length,1);
  assert.equal(repeated.materials.get("Metal")?.revision,2);
});

test("recurring subassemblies multiply exact mass without double-bonding paths", () => {
  const {volumes} = base();
  const selected = buildCatalog(policy,volumes,40);
  const value = overview(selected,"Stand");
  assert.deepEqual(value.totals,{
    mass:20000,bonded:4000,recycledWeighted:"132000000",recycledBasisPoints:6600,bondedBasisPoints:2000,
  });
  assert.deepEqual(value.materials.map(row=>[row.id,row.totals.mass,row.totals.bonded]),[
    ["Board",4000,4000],["Metal",14000,0],["Polymer",2000,0],
  ]);
  assert.deepEqual(value.parts.map(row=>row.id),["Foot","Panel","Shelf","Stand"]);
  const bonded = recoveryPath(selected,"Stand",["Panel"]);
  assert.equal(bonded.accessible,false);
  assert.equal(bonded.firstBarrier,"Panel");
  assert.equal(bonded.mass,4000);
  const reusable = recoveryPath(selected,"Stand",["Shelves","Feet"]);
  assert.equal(reusable.accessible,true);
  assert.deepEqual(reusable.steps.map(row=>row.connection),["screw","clip"]);
  assert.equal(reusable.part,"Foot");
  assert.throws(()=>recoveryPath(selected,"Stand",["Shelves","Panel"]),/unknown recovery slot/);
});

test("references with a cycle fail before any mass or trace can be issued", () => {
  const {volumes} = base();
  const replacement = read("newPlan",bytes("Shop","NewPlan",28,[
    withKind(Kind.Part,{id:"Foot",revision:2,name:"脚垫",material:"Polymer",mass:500,components:[
      {slot:"Back",part:"Stand",quantity:1,connection:"clip"},
    ]}),
  ]));
  const selected = buildCatalog(policy,[...volumes,replacement],40);
  assert.throws(()=>overview(selected,"Stand"),/cyclic assembly Stand at Shelves\/Feet\/Back/);
  assert.equal(overview(selected,"Panel").totals.mass,4000);
});

test("invalid fields stay attributable without erasing independently valid sibling records", () => {
  const {volumes} = base();
  const records = [
    withKind(Kind.Part,{id:"Frame",name:"坏件",revision:1,material:null,mass:17,components:[]}),
    withKind(Kind.Part,{id:"Case",name:"小箱",revision:1,material:"Metal",mass:100,components:[]}),
  ];
  const selected = buildCatalog(policy,[...volumes,read("additional",bytes("Shop","More",29,records))],40);
  const state = selected.outcomes.filter(row=>row.origin.file==="additional");
  assert.equal(state[0].state,"invalid");
  assert.match(state[0].detail ?? "",/mass contribution/);
  assert.equal(state[1].state,"registered");
  assert.equal(overview(selected,"Case").totals.mass,100);
  assert.equal(selected.parts.has("Frame"),false);
  assert.throws(()=>readPolicy({...policy,suppliers:policy.suppliers.slice(0,2)}),/item count/);
  assert.throws(()=>readPolicy({...policy,use:[{...policy.use[0],labCount:3}]}),/laboratories/);
  assert.equal(parts().length,4);
});
