import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { Kind } from "../src/intake/frames.js";
import { loadVolumes, manifest, readJSON, writeNew } from "../src/intake/files.js";
import { buildCatalog } from "../src/dossier/catalog.js";
import { overview } from "../src/dossier/assembly.js";
import { decide } from "../src/passport/decision.js";
import { issue, origins, seal, verify } from "../src/passport/archive.js";
import { compare } from "../src/passport/changes.js";
import { citedRecords } from "../src/passport/evidence.js";
import { base, bytes, files, policy, read, sample, withKind } from "./reference.js";

const request = {product:"Stand",use:"Show",at:40};

function correction(at: number, version=2) {
  return bytes("Depot","CorrectedMetal",at,[withKind(Kind.Material,{
    id:"Metal",revision:version,name:"再生铝证明修订",group:"metal",recycled:8400,
  })]);
}

test("qualified tests must cover exact transitive composition, use, and time", () => {
  const {volumes} = base();
  const early = decide(policy,buildCatalog(policy,volumes,22),{...request,at:22});
  assert.equal(early.approved,false);
  assert.deepEqual(early.labs,["LaboratoryA"]);
  assert.deepEqual(early.reasons,["too few independent passing laboratories"]);
  const accepted = decide(policy,buildCatalog(policy,volumes,40),request);
  assert.equal(accepted.approved,true);
  assert.deepEqual(accepted.labs,["LaboratoryA","LaboratoryB"]);
  assert.equal(accepted.samples.every(row=>row.status==="qualified"),true);
  const old = decide(policy,buildCatalog(policy,volumes,100),{...request,at:100});
  assert.equal(old.approved,false);
  assert.equal(old.samples.every(row=>row.status==="outdated"),true);
  const different = decide(policy,buildCatalog(policy,volumes,40),{...request,use:"Store"});
  assert.equal(different.approved,false);
  assert.deepEqual(different.samples,[]);
});

test("failed applicable result remains significant even with two good labs", () => {
  const {volumes,signature}=base();
  const bad=read("extra",bytes("LaboratoryA","Extra",29,[
    sample("Corroboration",signature,{cycles:10}),
    sample("SecondGood",signature),
    sample("Prior",signature,{partRevision:2,cycles:1}),
  ]));
  const result = decide(policy,buildCatalog(policy,[...volumes,bad],40),request);
  assert.equal(result.approved,false);
  assert.deepEqual(result.labs,["LaboratoryA","LaboratoryB"]);
  assert.deepEqual(result.samples.map(row=>[row.id,row.status]),[
    ["Corroboration","weak"],["Prior","wrong_composition"],
    ["SampleA","qualified"],["SecondGood","qualified"],["SampleB","qualified"],
  ]);
  assert.deepEqual(result.reasons,["applicable sample disagrees with use criteria"]);
  assert.throws(()=>issue(policy,[...volumes,bad],request,"Rejected"),/denied/);
});

test("a nested material change forces new samples but old passport still replays", () => {
  const {volumes,signature} = base(1);
  const first = issue(policy,volumes,request,"Early");
  const amended = [...volumes,read("corrected",correction(45),1)];
  const graph = overview(buildCatalog(policy,amended,55),"Stand");
  assert.equal(graph.root.revision,1);
  assert.notEqual(graph.composition,signature);
  assert.equal(graph.totals.recycledBasisPoints,6880);
  const invalid = decide(policy,buildCatalog(policy,amended,55),{...request,at:55});
  assert.equal(invalid.approved,false);
  assert.equal(invalid.samples.every(row=>row.status==="wrong_composition"),true);
  const retested = [
    read("testedA",bytes("LaboratoryA","RetestA",50,[sample("SampleA",graph.composition,{revision:2})])),
    read("testedB",bytes("LaboratoryB","RetestB",50,[sample("SampleB",graph.composition,{revision:2})])),
  ];
  const updated = [...amended,...retested];
  const after = issue(policy,updated,{...request,at:55},"Later");
  assert.notEqual(first.seal,after.seal);
  assert.equal(verify(first,updated.slice().reverse()).identical,true);
  assert.equal(verify(after,updated).identical,true);
  assert.equal(origins(first,"Metal")[0].file,"originalMat");
  assert.equal(origins(after,"Metal")[0].file,"corrected");
  assert.equal(origins(first,"SampleA")[0].file,"originalLabA");
  assert.equal(origins(after,"SampleA")[0].file,"testedA");
  const differences = compare(first,after);
  assert.equal(differences.sameComposition,false);
  assert.deepEqual(differences.changes.totals,[{field:"recycledBasisPoints",before:6600,after:6880}]);
  assert.deepEqual(differences.changes.parts,[]);
  assert.deepEqual(differences.changes.samples.map(row=>[row.id,row.activity]),[
    ["SampleA","revised"],["SampleB","revised"],
  ]);
  assert.equal(differences.changes.materials[0].id,"Metal");
  assert.equal(differences.changes.materials[0].after?.origin.file,"corrected");
  assert.throws(()=>compare(after,first),/successive issues/);
});

test("rechecking a self-consistent altered public record finds a concrete difference", () => {
  const {volumes}=base();
  const value=issue(policy,volumes,request,"Release");
  const modified=structuredClone(value);
  modified.body.decision.assembly!.totals.recycledBasisPoints=9999;
  assert.throws(()=>verify(modified,volumes),/broken or unsupported/);
  modified.seal=seal(modified.body);
  const rejected=verify(modified,volumes);
  assert.equal(rejected.identical,false);
  assert.equal(rejected.changed,"body.decision.assembly.totals.recycledBasisPoints");
  assert.equal(rejected.actual,value.seal);
  assert.equal(verify(value,volumes).changed,null);
  assert.equal(seal({a:1,b:"甲"}),seal({b:"甲",a:1}));
  assert.throws(()=>seal({bad:Infinity}),/unsupported/);
});

test("archive lookups compare the original volume and exact cited frame", () => {
  const {volumes,data} = base(1);
  const issued=issue(policy,volumes,request,"First");
  const results=citedRecords(issued,"Polymer",volumes);
  assert.equal(results.length,1);
  assert.equal(results[0].kind,Kind.Material);
  assert.equal(results[0].origin.file,"originalMat");
  assert.equal((results[0].record as {id:string}).id,"Polymer");
  assert.equal(results[0].source,volumes[0].sha256);
  assert.deepEqual(citedRecords(issued,"Missing",volumes),[]);
  const corrupt=Buffer.from(data[0].bytes);
  corrupt[corrupt.length-1]^=1;
  assert.throws(()=>citedRecords(issued,"Polymer",[read("originalMat",corrupt)]),/missing original/);
  const wrong=structuredClone(issued);
  wrong.body.decision.assembly!.materials[0].origin.offset+=1;
  wrong.seal=seal(wrong.body);
  assert.throws(()=>citedRecords(wrong,"Board",volumes),/range differs/);
});

test("review reports assembly and sample boundaries together", () => {
  const {volumes}=base(1);
  const strict = {
    ...policy,
    use: policy.use.map(use=>use.id==="Show"?{...use,maxMass:19999,minRecycled:6601,maxBonded:1999}:use),
  };
  const result = decide(strict,buildCatalog(strict,volumes,40),request);
  assert.deepEqual(result.reasons,[
    "mass above use limit","verified recycled share below use limit","permanently connected mass above use limit",
  ]);
  assert.equal(result.approved,false);
  assert.deepEqual(result.labs,["LaboratoryA","LaboratoryB"]);
  const incomplete = decide(policy,buildCatalog(policy,volumes.slice(0,1),40),request);
  assert.equal(incomplete.assembly,null);
  assert.deepEqual(incomplete.reasons,["missing part Stand"]);
  assert.throws(()=>decide(policy,buildCatalog(policy,volumes,39),request),/cutoff/);
});

test("issue files never overwrite and manifest cannot select paths outside its directory", async t => {
  const {folder,manifest:source}=await files();
  t.after(()=>rm(folder,{recursive:true,force:true}));
  assert.equal((await loadVolumes(source,1)).length,4);
  assert.throws(()=>manifest({volumes:[{id:"bad",file:"../escaped"}]}),/relative descendant/);
  assert.throws(()=>manifest({volumes:[{id:"same",file:"file"},{id:"same",file:"next"}]}),/duplicate/);
  const outside=folder+"-external";
  await writeFile(outside,"unused");
  t.after(()=>rm(outside,{force:true}));
  await symlink(outside,join(folder,"actual"));
  const escape=join(folder,"other.json");
  await writeFile(escape,JSON.stringify({volumes:[{id:"test",file:"actual"}]}));
  await assert.rejects(()=>loadVolumes(escape,1),/resolved outside/);
  const target=join(folder,"output.json");
  const attempts=await Promise.allSettled([writeNew(target,{row:1}),writeNew(target,{row:2})]);
  assert.equal(attempts.filter(row=>row.status==="fulfilled").length,1);
  assert.ok([1,2].includes((await readJSON(target) as {row:number}).row));
});

test("CLI issues, verifies under different read widths, and checks original bytes", async t => {
  const inputs=await files();
  t.after(()=>rm(inputs.folder,{recursive:true,force:true}));
  const entry=new URL("../src/cli.js",import.meta.url).pathname;
  const using=["--volumes",inputs.manifest];
  const plan=["--policy",inputs.rules,"--product","Stand","--use","Show","--at","40"];
  const run=(...params:string[])=>JSON.parse(execFileSync(process.execPath,[entry,...params],{encoding:"utf8"}));
  const target=join(inputs.folder,"first.json");
  const preview=run("review",...using,...plan,"--width","2");
  assert.deepEqual(preview.labs,["LaboratoryA","LaboratoryB"]);
  assert.equal(preview.assembly.totals.mass,20000);
  const issued=run("issue",...using,...plan,"--issue","First","--out",target,"--width","31");
  assert.match(issued.seal,/^[a-f0-9]{64}$/);
  const replay=run("verify",...using,"--archive",target,"--width","1");
  assert.equal(replay.identical,true);
  const evidence=run("evidence",...using,"--archive",target,"--reference","Foot");
  assert.equal(evidence[0].record.material,"Polymer");
  const existing=await readFile(target,"utf8");
  const overwritten=spawnSync(process.execPath,[entry,"issue",...using,...plan,"--issue","Next","--out",target]);
  assert.equal(overwritten.status,1);
  assert.match(overwritten.stderr.toString(),/EEXIST/);
  assert.equal(await readFile(target,"utf8"),existing);
  const rejected=spawnSync(process.execPath,[entry,"review",...using,...plan.slice(0,-1),"21"]);
  assert.equal(rejected.status,2);
  assert.equal(JSON.parse(rejected.stdout.toString()).approved,false);
});
