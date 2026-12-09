import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Kind } from "../src/intake/frames.js";
import { base, bytes, files, policy, sample, withKind } from "./reference.js";
import { overview } from "../src/dossier/assembly.js";
import { buildCatalog } from "../src/dossier/catalog.js";
import { read } from "./reference.js";

const original=base(1);
const changed={
  name:"newMetal",
  file:"new-metal.gdp",
  bytes:bytes("Depot","NewMetal",45,[
    withKind(Kind.Material,{id:"Metal",revision:2,name:"新铝材",group:"metal",recycled:8400}),
  ]),
};
const newer = overview(buildCatalog(policy,[...original.volumes,read(changed.name,changed.bytes)],55),"Stand");
const a={name:"newSampleA",file:"sample-a.gdp",bytes:bytes("LaboratoryA","NewTestA",50,[
  sample("SampleA",newer.composition,{revision:2}),
])};
const b={name:"newSampleB",file:"sample-b.gdp",bytes:bytes("LaboratoryB","NewTestB",50,[
  sample("SampleB",newer.composition,{revision:2}),
])};
const fixture=await files([changed,a,b]);
const cli=new URL("../src/cli.js",import.meta.url).pathname;
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));
const sources=["--volumes",fixture.manifest];
const product=["--policy",fixture.rules,"--product","Stand","--use","Show"];
const first=join(fixture.folder,"early.json");
const second=join(fixture.folder,"late.json");
try {
  const early=run("issue",...sources,...product,"--at","40","--issue","Early","--out",first,"--width","1");
  const late=run("issue",...sources,...product,"--at","55","--issue","Late","--out",second,"--width","27");
  assert.notEqual(early.seal,late.seal);
  for (const archive of [first,second]) {
    const checked=run("verify",...sources,"--archive",archive,"--width","65536");
    assert.equal(checked.identical,true);
  }
  const before=run("evidence",...sources,"--archive",first,"--reference","Metal");
  const after=run("evidence",...sources,"--archive",second,"--reference","Metal");
  assert.equal(before[0].record.recycled,8000);
  assert.equal(after[0].record.recycled,8400);
  assert.equal(after[0].origin.file,"newMetal");
  const path=run("recovery",...sources,"--policy",fixture.rules,"--product","Stand","--at","55","--path","Shelves/Feet");
  assert.equal(path.accessible,true);
  assert.equal(path.part,"Foot");
  const usable=run("review",...sources,...product,"--at","55");
  assert.equal(usable.assembly.totals.recycledBasisPoints,6880);
  assert.deepEqual(usable.labs,["LaboratoryA","LaboratoryB"]);
  const damaged=join(fixture.folder,"damaged.gdp");
  await writeFile(damaged,changed.bytes.subarray(0,-1));
  const oldManifest=join(fixture.folder,"suspect.json");
  await writeFile(oldManifest,JSON.stringify({volumes:[
    ...original.data.map(row=>({id:row.name,file:row.file})),
    {id:"suspect",file:"damaged.gdp"},
  ]}));
  const dryRun=run("catalog","--volumes",oldManifest,"--policy",fixture.rules,"--at","55","--width","3");
  assert.equal(dryRun.sources.find((row:{file:string})=>row.file==="suspect").state,"incomplete");
  assert.equal(dryRun.materials.find((row:{id:string})=>row.id==="Metal").revision,1);
  console.log(JSON.stringify({ before:early.issue, after:late.issue, replayed:2,
    oldMetal:before[0].origin.file,newMetal:after[0].origin.file,recovery:path.part }));
} finally {
  await rm(fixture.folder,{recursive:true,force:true});
}
