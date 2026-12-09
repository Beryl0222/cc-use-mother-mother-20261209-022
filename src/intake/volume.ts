import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { code, digest, integer, keys, object } from "../dossier/fields.js";
import { encodeFrame, FrameDecoder, FrameError, Kind, MAGIC, MAX_VOLUME, type Frame } from "./frames.js";

export type Issue = {
  offset: number;
  reason: string;
};

export interface Origin {
  editorialVolume: string;
  supplier: string;
  file: string;
  offset: number;
  end: number;
  digest: string;
}

export interface VolumeHeader {
  supplier: string;
  volume: string;
  received: number;
}

export type ContentKind = Kind.Material | Kind.Part | Kind.Test | Kind.Withdraw;

export interface Item {
  kind: ContentKind;
  value: unknown;
  origin: Origin;
}

export interface Volume {
  file: string;
  sha256: string;
  length: number;
  header: VolumeHeader | null;
  complete: boolean;
  problems: Issue[];
  items: Item[];
}

export interface VolumeRecord {
  kind: ContentKind;
  value: unknown;
}

const MAX_ITEMS = 12000;

function isContent(kind: Kind): kind is ContentKind {
  return kind === Kind.Material || kind === Kind.Part || kind === Kind.Test || kind === Kind.Withdraw;
}

function start(value: unknown): VolumeHeader {
  const row = object(value, "opening frame");
  keys(row, ["supplier", "volume", "received"], "opening frame");
  return {
    supplier: code(row.supplier, "supplier"),
    volume: code(row.volume, "volume"),
    received: integer(row.received, "received"),
  };
}

class VolumeReader {
  private readonly decoder: FrameDecoder;
  private readonly hash = createHash("sha256");
  private readonly bodyHash = createHash("sha256");
  private readonly problems: Issue[] = [];
  private readonly items: Item[] = [];
  private header: VolumeHeader | null = null;
  private length = 0;
  private closed = false;
  private parseFailed = false;

  constructor(private readonly file: string) {
    this.decoder = new FrameDecoder(frame => this.process(frame));
  }

  private problem(reason: string, offset: number) {
    if (this.problems.length < 32) {
      this.problems.push({ reason, offset });
    }
  }

  private process(frame: Frame) {
    try {
      if (this.closed) {
        throw new Error("frame after closing record");
      }
      if (this.header === null) {
        if (frame.kind !== Kind.Start || frame.start !== MAGIC.length) {
          throw new Error("volume must begin with an opening record");
        }
        this.header = start(frame.value);
        return;
      }
      if (frame.kind === Kind.End) {
        this.close(frame);
        return;
      }
      if (!isContent(frame.kind)) {
        throw new Error("opening record repeated");
      }
      if (this.items.length === MAX_ITEMS) {
        throw new Error("too many records in volume");
      }
      this.bodyHash.update(Buffer.from(frame.frameDigest, "hex"));
      this.items.push({
        kind: frame.kind,
        value: frame.value,
        origin: {
          editorialVolume: this.header.volume,
          supplier: this.header.supplier,
          file: this.file,
          offset: frame.start,
          end: frame.end,
          digest: frame.frameDigest,
        },
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      this.problem(error.message, frame.start);
    }
  }

  private close(frame: Frame) {
    this.closed = true;
    const row = object(frame.value, "closing frame");
    keys(row, ["count", "body"], "closing frame");
    if (integer(row.count, "record count", 0, MAX_ITEMS) !== this.items.length) {
      this.problem("closing record has the wrong count", frame.start);
    }
    if (digest(row.body, "closing checksum") !== this.bodyHash.digest("hex")) {
      this.problem("closing record has the wrong checksum", frame.start);
    }
  }

  push(bytes: Buffer) {
    this.length += bytes.length;
    if (this.length > MAX_VOLUME) throw new Error("volume exceeds byte limit");
    this.hash.update(bytes);
    if (!this.parseFailed) {
      this.parse(() => this.decoder.push(bytes));
    }
  }

  private parse(fn: () => void) {
    try {
      fn();
    } catch (error) {
      if (!(error instanceof FrameError)) throw error;
      this.problem(error.issue, error.offset);
      this.parseFailed = true;
    }
  }

  finish(): Volume {
    if (!this.parseFailed) this.parse(() => this.decoder.finish());
    if (!this.header) this.problem("opening record absent", 0);
    if (!this.closed) this.problem("closing record absent", this.length);
    const complete = this.problems.length === 0;
    return {
      file: this.file,
      sha256: this.hash.digest("hex"),
      length: this.length,
      header: this.header,
      complete,
      problems: this.problems,
      items: complete ? this.items : [],
    };
  }
}

export function parseVolume(file: string, chunks: Iterable<Buffer>): Volume {
  const volume = new VolumeReader(file);
  for (const chunk of chunks) volume.push(chunk);
  return volume.finish();
}

export async function readVolume(file: string, path: string, width: number): Promise<Volume> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_VOLUME)) {
      throw new Error(file + " is not a bounded regular file");
    }
    const volume = new VolumeReader(file);
    for await (const chunk of handle.createReadStream({ highWaterMark: width, autoClose: false })) {
      volume.push(chunk as Buffer);
    }
    const result = volume.finish();
    const after = await handle.stat({ bigint: true });
    if (BigInt(result.length) !== before.size || before.size !== after.size ||
      before.ctimeNs !== after.ctimeNs || before.mtimeNs !== after.mtimeNs) {
      throw new Error(file + " changed during review");
    }
    return result;
  } finally {
    await handle.close();
  }
}

export function encodeVolume(head: VolumeHeader, records: VolumeRecord[]): Buffer {
  const header = encodeFrame(Kind.Start, start(head));
  if (records.length > MAX_ITEMS) {
    throw new Error("too many records");
  }
  let length = MAGIC.length + header.length;
  const hash = createHash("sha256");
  const frames = records.map(record => {
    if (!isContent(record.kind)) throw new Error("invalid content type");
    const frame = encodeFrame(record.kind, record.value);
    length += frame.length;
    if (length > MAX_VOLUME) throw new Error("volume exceeds byte limit");
    hash.update(frame.subarray(-32));
    return frame;
  });
  const close = encodeFrame(Kind.End, { count: records.length, body: hash.digest("hex") });
  if (length + close.length > MAX_VOLUME) throw new Error("volume exceeds byte limit");
  return Buffer.concat([MAGIC, header, ...frames, close]);
}
