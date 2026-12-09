import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, realpath, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative } from "node:path";
import { appList, code, integer, keys, object, unique } from "../dossier/fields.js";
import { readVolume, type Volume } from "./volume.js";

export async function readJSON(path: string, limit = 8 * 1024 * 1024): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint:true });
    if (!before.isFile() || before.size > BigInt(limit)) throw new Error("bounded JSON file required: "+path);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose:false })) {
      const part = chunk as Buffer;
      size += part.length;
      if (size > limit) throw new Error("JSON exceeds byte limit: "+path);
      chunks.push(part);
    }
    const after = await handle.stat({ bigint:true });
    if (BigInt(size)!==before.size || before.size!==after.size || before.mtimeNs!==after.mtimeNs ||
      before.ctimeNs!==after.ctimeNs) {
      throw new Error("JSON changed while reading: "+path);
    }
    const read = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true});
    return JSON.parse(read.decode(Buffer.concat(chunks)));
  } finally {
    await handle.close();
  }
}

interface SourceFile {
  id: string;
  filename: string;
}

export function manifest(raw: unknown): SourceFile[] {
  const data = object(raw,"source manifest");
  keys(data,["volumes"],"source manifest");
  const volumes = appList(data.volumes,"volumes",1,40,item=>{
    const row = object(item,"volume location");
    keys(row,["id","file"],"volume location");
    if (typeof row.file!=="string" || row.file.includes("\0") || isAbsolute(row.file) ||
      row.file.split(/[\\/]/).some(name=>!name || name==="." || name==="..")) {
      throw new Error("source must be a relative descendant of the manifest directory");
    }
    return { id:code(row.id,"source label"), filename:row.file };
  });
  unique(volumes.map(row=>row.id),"source labels");
  return volumes;
}

export async function loadVolumes(path: string, width: unknown) {
  const size = integer(width,"read width",1,1024*1024);
  const rows = manifest(await readJSON(path,64*1024));
  const parent = await realpath(dirname(path));
  const result: Volume[] = [];
  let used = 0;
  for (const item of rows) {
    const resolved = await realpath(join(parent,item.filename));
    const route = relative(parent,resolved);
    if (!route || route===".." || route.startsWith("../") || isAbsolute(route)) {
      throw new Error("source resolved outside the manifest directory");
    }
    const parsed = await readVolume(item.id,resolved,size);
    used += parsed.length;
    if (used > 96 * 1024 * 1024) throw new Error("source files exceed aggregate byte limit");
    result.push(parsed);
  }
  return result;
}

export async function writeNew(path: string, value: unknown) {
  const filename = "."+basename(path)+"."+randomUUID()+".tmp";
  const temporary = join(dirname(path),filename);
  const output = await open(temporary,"wx",0o600);
  try {
    try {
      await output.writeFile(JSON.stringify(value,null,2)+"\n");
      await output.sync();
    } finally {
      await output.close();
    }
    await link(temporary,path);
  } finally {
    await unlink(temporary);
  }
}
