import { writeFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Kind } from "../src/intake/frames.js";
import { encodeVolume, parseVolume, type ContentKind, type VolumeRecord } from "../src/intake/volume.js";
import { readPolicy } from "../src/dossier/model.js";
import { buildCatalog } from "../src/dossier/catalog.js";
import { overview } from "../src/dossier/assembly.js";

export const policy = readPolicy({
  programme:"JuniperShow",
  suppliers:[
    {id:"Depot",role:"supplier"},{id:"Shop",role:"workshop"},
    {id:"LaboratoryA",role:"lab"},{id:"LaboratoryB",role:"lab"},
  ],
  use:[
    {id:"Show",labCount:2,minLoad:100,minCycles:50,minRecycled:6500,maxMass:21000,maxBonded:2500},
    {id:"Store",labCount:1,minLoad:50,minCycles:20,minRecycled:5500,maxMass:26000,maxBonded:3500},
  ],
});

export function withKind(kind: ContentKind,value: unknown): VolumeRecord {
  return {kind,value};
}

export function materials(): VolumeRecord[] {
  return [
    withKind(Kind.Material, {id:"Metal",revision:1,name:"再生铝·甲",group:"metal",recycled:8000}),
    withKind(Kind.Material, {id:"Polymer",revision:1,name:'再生塑料"脚垫"',group:"polymer",recycled:2000}),
    withKind(Kind.Material, {id:"Board",revision:1,name:"板材 Café",group:"wood",recycled:4000}),
  ];
}

export function parts(): VolumeRecord[] {
  return [
    withKind(Kind.Part,{id:"Foot",revision:1,name:"软件脚垫",material:"Polymer",mass:500,components:[]}),
    withKind(Kind.Part,{id:"Shelf",revision:1,name:"金属架",material:"Metal",mass:7000,components:[
      {slot:"Feet",part:"Foot",quantity:2,connection:"clip"},
    ]}),
    withKind(Kind.Part,{id:"Panel",revision:1,name:"展示板",material:"Board",mass:4000,components:[]}),
    withKind(Kind.Part,{id:"Stand",revision:1,name:"简易展架",material:null,mass:0,components:[
      {slot:"Shelves",part:"Shelf",quantity:2,connection:"screw"},
      {slot:"Panel",part:"Panel",quantity:1,connection:"adhesive"},
    ]}),
  ];
}

export function bytes(supplier:string,volume:string,received:number,rows:VolumeRecord[]) {
  return encodeVolume({supplier,volume,received},rows);
}

export function split(value: Buffer, width: number) {
  const cuts: Buffer[] = [];
  for (let at=0;at<value.length;at+=width) cuts.push(value.subarray(at,at+width));
  return cuts;
}

export function read(name:string,value:Buffer,width=13) {
  return parseVolume(name,split(value,width));
}

export function sample(id:string, composition:string, values:Record<string,unknown>={}): VolumeRecord {
  return withKind(Kind.Test,{
    id,
    revision:1,
    name:"展架承载和装卸样件",
    part:"Stand",
    partRevision:1,
    composition,
    use:"Show",
    validFrom:20,
    validUntil:100,
    load:115,
    cycles:80,
    ...values,
  });
}

export function base(width=13) {
  const data = [
    {name:"originalMat", file:"materials.gdp", bytes:bytes("Depot","Materials",10,materials())},
    {name:"originalParts", file:"parts.gdp", bytes:bytes("Shop","Bill",11,parts())},
  ];
  const preliminary = data.map(row=>read(row.name,row.bytes,width));
  const signature = overview(buildCatalog(policy,preliminary,20),"Stand").composition;
  data.push(
    {name:"originalLabA", file:"lab-one.gdp", bytes:bytes("LaboratoryA","WitnessA",22,[sample("SampleA",signature)])},
    {name:"originalLabB", file:"lab-two.gdp", bytes:bytes("LaboratoryB","WitnessB",24,[sample("SampleB",signature)])},
  );
  return { data, volumes:data.map(row=>read(row.name,row.bytes,width)), signature };
}

export async function files(extra: ReturnType<typeof base>["data"] = []) {
  const folder = await mkdtemp(join(tmpdir(),"passport-desk-"));
  const stream = [...base().data,...extra];
  const manifest = join(folder,"manifest.json");
  const rules = join(folder,"policy.json");
  await Promise.all([
    writeFile(rules,JSON.stringify(policy)),
    writeFile(manifest,JSON.stringify({volumes:stream.map(source=>({id:source.name,file:source.file}))})),
    ...stream.map(source=>writeFile(join(folder,source.file),source.bytes)),
  ]);
  return {folder,manifest,rules};
}
