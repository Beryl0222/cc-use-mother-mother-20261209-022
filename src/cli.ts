import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadVolumes, readJSON, writeNew } from "./intake/files.js";
import { overview, recoveryPath } from "./dossier/assembly.js";
import { buildCatalog } from "./dossier/catalog.js";
import { appList, code, integer } from "./dossier/fields.js";
import { readPolicy } from "./dossier/model.js";
import { decide, readRequest } from "./passport/decision.js";
import { issue, verify } from "./passport/archive.js";
import { compare } from "./passport/changes.js";
import { citedRecords } from "./passport/evidence.js";

const ARGUMENTS = {
  policy: {type:"string"},
  volumes: {type:"string"},
  width: {type:"string",default:"65536"},
  product: {type:"string"},
  use: {type:"string"},
  at: {type:"string"},
  issue: {type:"string"},
  out: {type:"string"},
  archive: {type:"string"},
  prior: {type:"string"},
  reference: {type:"string"},
  path: {type:"string"},
} as const;

type Options = Partial<Record<keyof typeof ARGUMENTS,string>>;
type Operation = "catalog" | "assembly" | "recovery" | "review" | "issue" | "verify" | "evidence" | "compare";

const operations: Operation[] = ["catalog","assembly","recovery","review","issue","verify","evidence","compare"];

function requireValue(options: Options,key: keyof Options) {
  const value = options[key];
  if (!value) throw new Error("missing --"+key);
  return value;
}

function minute(str: string, subject: string) {
  if (!/^(0|[1-9][0-9]*)$/.test(str)) throw new Error(subject+" requires a decimal integer");
  return integer(Number(str),subject);
}

function output(result: unknown) {
  process.stdout.write(JSON.stringify(result,null,2)+"\n");
}

export async function run(args: string[]) {
  const [command,...tail] = args;
  const operation = operations.find(row=>row===command);
  if (!operation) throw new Error("available operations: "+operations.join(", "));
  const {values} = parseArgs({args:tail,options:ARGUMENTS,allowPositionals:false});
  if (operation==="compare") {
    const before = await readJSON(requireValue(values,"prior"));
    const after = await readJSON(requireValue(values,"archive"));
    output(compare(before,after));
    return 0;
  }
  const volumes = await loadVolumes(requireValue(values,"volumes"),minute(values.width!,"read width"));
  if (operation==="verify" || operation==="evidence") {
    const raw = await readJSON(requireValue(values,"archive"));
    if (operation==="verify") {
      const verdict = verify(raw,volumes);
      output(verdict);
      return verdict.identical ? 0 : 3;
    }
    const results = citedRecords(raw, requireValue(values,"reference"),volumes);
    output(results);
    return results.length ? 0 : 3;
  }

  const policy = readPolicy(await readJSON(requireValue(values,"policy")));
  const at = minute(requireValue(values,"at"),"review time");
  const catalog = buildCatalog(policy,volumes,at);
  if (operation==="catalog") {
    output({
      cutoff:at,
      sources:catalog.sources,
      decisions:catalog.outcomes,
      materials:[...catalog.materials.values()],
      parts:[...catalog.parts.values()],
      samples:[...catalog.samples.values()],
    });
    return 0;
  }
  const product = code(requireValue(values,"product"),"product");
  if (operation==="assembly") {
    output(overview(catalog,product));
    return 0;
  }
  if (operation==="recovery") {
    const route = appList(requireValue(values,"path").split("/"),"recovery path",1,32,
      slot=>code(slot,"slot"));
    output(recoveryPath(catalog,product,route));
    return 0;
  }
  const request = readRequest({ product, use:requireValue(values,"use"), at });
  if (operation==="review") {
    const result = decide(policy,catalog,request);
    output(result);
    return result.approved ? 0 : 2;
  }
  const archive = issue(policy,volumes,request,requireValue(values,"issue"));
  await writeNew(requireValue(values,"out"),archive);
  output({ issue:archive.body.issue, seal:archive.seal, product:archive.body.decision.request.product });
  return 0;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2)).then(status=>{
    process.exitCode=status;
  }).catch((error:unknown)=>{
    process.stderr.write((error instanceof Error ? error.message : String(error))+"\n");
    process.exitCode=1;
  });
}
