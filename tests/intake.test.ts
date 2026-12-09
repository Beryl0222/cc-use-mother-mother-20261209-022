import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { encodeFrame, FrameDecoder, FrameError, Kind, MAGIC, type Frame } from "../src/intake/frames.js";
import { parseVolume } from "../src/intake/volume.js";
import { base, bytes, materials, read, split } from "./reference.js";

function decode(chunks: Buffer[]) {
  const records: Frame[] = [];
  const decoder = new FrameDecoder(row=>records.push(row));
  for (const chunk of chunks) decoder.push(chunk);
  decoder.finish();
  return records;
}

test("all two-way cuts preserve multi-byte series, original offsets and digest", () => {
  const wrapped = bytes("Depot","BatchA",10,materials());
  const original = read("transfer",wrapped,wrapped.length);
  assert.equal(original.complete,true);
  assert.equal(original.header?.volume,"BatchA");
  assert.equal(original.items.length,3);
  for (let at=0; at<=wrapped.length; at++) {
    const chunks = [wrapped.subarray(0,at),Buffer.alloc(0),wrapped.subarray(at)];
    assert.deepEqual(parseVolume("transfer",chunks),original,"cut "+at);
  }
  const metal = original.items[0];
  const frame = wrapped.subarray(metal.origin.offset,metal.origin.end);
  assert.equal(metal.origin.digest,createHash("sha256").update(frame.subarray(0,-32)).digest("hex"));
  assert.equal((metal.value as {name:string}).name,"再生铝·甲");
  assert.equal(metal.origin.offset>MAGIC.length,true);
});

test("decode two sessions interleaved and retain distinct record offsets", () => {
  const first = Buffer.concat([MAGIC,encodeFrame(Kind.Material,{name:"甲😀"}),encodeFrame(Kind.Test,{ref:"A"})]);
  const second = Buffer.concat([MAGIC,encodeFrame(Kind.Test,{ref:"B",name:"乙"})]);
  const a: Frame[] = [];
  const b: Frame[] = [];
  const x = new FrameDecoder(row=>a.push(row));
  const y = new FrameDecoder(row=>b.push(row));
  const all = split(first,3);
  const other = split(second,2);
  for (let i=0;i<Math.max(all.length,other.length);i++) {
    if (all[i]) x.push(all[i]);
    if (other[i]) y.push(other[i]);
  }
  x.finish();
  y.finish();
  x.finish();
  assert.deepEqual(a,decode([first]));
  assert.deepEqual(b,decode([second]));
  assert.equal(a[1].start,a[0].end);
  assert.equal(b[0].start,MAGIC.length);
  assert.throws(()=>x.push(Buffer.alloc(0)),/closed/);
});

test("checksum error fails closed, without treating subsequent bytes as a start", () => {
  const full = bytes("Depot","BatchA",10,materials());
  const readback = read("complete",full);
  const bad = Buffer.from(full);
  const offset = readback.items[1].origin.offset;
  bad[offset+7] ^= 1;
  for (const width of [1,11,5000]) {
    const rejected = read("corrupt",bad,width);
    assert.equal(rejected.complete,false);
    assert.equal(rejected.items.length,0);
    assert.equal(rejected.header?.volume,"BatchA");
    assert.deepEqual(rejected.problems[0],{offset,reason:"frame checksum mismatch"});
    assert.equal(rejected.sha256,createHash("sha256").update(bad).digest("hex"));
  }
});

test("ambiguous length and invalid UTF-8 give stable diagnostics", () => {
  const excessive = Buffer.from([Kind.Material,0,2,0,0]);
  const decoder = new FrameDecoder(()=>assert.fail("invalid frame must not be emitted"));
  assert.throws(()=>decoder.push(Buffer.concat([MAGIC,excessive])),(error: unknown)=>{
    return error instanceof FrameError && error.offset===MAGIC.length+1 && error.issue==="invalid frame length";
  });
  assert.throws(()=>decoder.finish(),/invalid frame length/);
  const header = Buffer.from([Kind.Test,0,0,0,2]);
  const payload = Buffer.from([0xc3,0x28]);
  const digest = createHash("sha256").update(header).update(payload).digest();
  const bad = Buffer.concat([MAGIC,header,payload,digest]);
  assert.throws(()=>decode(split(bad,1)),(error:unknown)=>{
    return error instanceof FrameError && error.offset===MAGIC.length+5 &&
      error.issue==="frame is not UTF-8 JSON";
  });
  assert.throws(()=>decode([Buffer.from([0])]),/invalid package header/);
});

test("volume termination requires closing count, body proof, and physical EOF", () => {
  const valid = bytes("Depot","One",12,materials());
  const [,...rest] = decode([valid]);
  const latest = rest.at(-1)!;
  const truncated = read("trunc",valid.subarray(0,-1),17);
  assert.equal(truncated.complete,false);
  assert.deepEqual(truncated.problems.map(row=>row.reason),["incomplete package or frame","closing record absent"]);
  const wrong = Buffer.concat([valid.subarray(0,latest.start),
    encodeFrame(Kind.End,{count:0,body:"0".repeat(64)})]);
  const checked = read("badFooter",wrong);
  assert.deepEqual(checked.problems.map(row=>row.reason),[
    "closing record has the wrong count","closing record has the wrong checksum",
  ]);
  const appended = read("trailing",Buffer.concat([valid,encodeFrame(Kind.Material,materials()[0].value)]));
  assert.deepEqual(appended.problems.map(row=>row.reason),["frame after closing record"]);
  assert.equal(appended.items.length,0);
});

test("input fixtures cover all supported domain records and seal an empty package", () => {
  const packets = base().data.map(row=>decode([row.bytes]));
  assert.ok(packets.every(rows=>rows[0].kind===Kind.Start && rows.at(-1)?.kind===Kind.End));
  assert.deepEqual(new Set(packets.flat().map(row=>row.kind)),
    new Set([Kind.Start,Kind.End,Kind.Material,Kind.Part,Kind.Test]));
  const empty = read("empty",bytes("Depot","NoItems",0,[]),1);
  assert.equal(empty.complete,true);
  assert.deepEqual(empty.items,[]);
  assert.equal(empty.header?.received,0);
  assert.throws(()=>bytes("Depot","Invalid",-1,[]),/range/);
});
