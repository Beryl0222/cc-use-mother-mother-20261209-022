import { createHash, timingSafeEqual } from "node:crypto";

export const MAGIC = Buffer.from([0x47, 0x44, 0x50, 0x01]);
export const HEADER_BYTES = 5;
export const HASH_BYTES = 32;
export const MAX_PAYLOAD = 65_536;
export const MAX_VOLUME = 32 * 1024 * 1024;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export const enum Kind {
  Start = 1,
  Material = 2,
  Part = 3,
  Test = 4,
  Withdraw = 5,
  End = 255,
}

export interface Frame {
  kind: Kind;
  value: unknown;
  start: number;
  end: number;
  frameDigest: string;
}

export function checksum(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function knownKind(value: number): value is Kind {
  return (value >= Kind.Start && value <= Kind.Withdraw) || value === Kind.End;
}

export class FrameError extends Error {
  constructor(readonly issue: string, readonly offset: number) {
    super(issue + " at byte " + offset);
    this.name = "FrameError";
  }
}

type State = "magic" | "header" | "payload" | "hash" | "failed" | "finished";

export class FrameDecoder {
  private state: State = "magic";
  private magicIndex = 0;
  private absolute = 0;
  private frameStart = MAGIC.length;
  private header = Buffer.alloc(HEADER_BYTES);
  private headerLength = 0;
  private body = Buffer.alloc(0);
  private bodyLength = 0;
  private trailer = Buffer.alloc(HASH_BYTES);
  private trailerLength = 0;
  private fault?: FrameError;

  constructor(private readonly visit: (record: Frame) => void) {}

  private reject(issue: string, offset: number): never {
    this.state = "failed";
    this.fault = new FrameError(issue, offset);
    throw this.fault;
  }

  private offsetOfCurrentFrame() {
    return this.absolute - this.frameStart;
  }

  private permitBytes(length: number) {
    if (this.absolute + length > MAX_VOLUME) {
      this.reject("volume exceeds byte limit", this.absolute);
    }
  }

  private readMagic(chunk: Buffer, offset: number): number {
    const usable = Math.min(MAGIC.length - this.magicIndex, chunk.length - offset);
    for (let i = 0; i < usable; i++) {
      if (MAGIC[this.magicIndex] !== chunk[offset + i]) {
        this.reject("invalid package header", this.absolute);
      }
      this.magicIndex++;
      this.absolute++;
    }
    if (this.magicIndex === MAGIC.length) {
      this.state = "header";
    }
    return usable;
  }

  private readHeader(chunk: Buffer, offset: number): number {
    const take = Math.min(HEADER_BYTES - this.headerLength, chunk.length - offset);
    chunk.copy(this.header, this.headerLength, offset, offset + take);
    this.headerLength += take;
    this.absolute += take;
    if (this.headerLength === HEADER_BYTES) {
      const kind = this.header[0];
      const length = this.header.readUInt32BE(1);
      if (!knownKind(kind)) {
        this.reject("unknown frame type", this.frameStart);
      }
      if (!length || length > MAX_PAYLOAD) {
        this.reject("invalid frame length", this.frameStart + 1);
      }
      this.body = Buffer.allocUnsafe(length);
      this.state = "payload";
    }
    return take;
  }

  private readPayload(chunk: Buffer, offset: number): number {
    const take = Math.min(this.body.length - this.bodyLength, chunk.length - offset);
    chunk.copy(this.body, this.bodyLength, offset, offset + take);
    this.bodyLength += take;
    this.absolute += take;
    if (this.bodyLength === this.body.length) {
      this.state = "hash";
    }
    return take;
  }

  private readHash(chunk: Buffer, offset: number): number {
    const take = Math.min(HASH_BYTES - this.trailerLength, chunk.length - offset);
    chunk.copy(this.trailer, this.trailerLength, offset, offset + take);
    this.trailerLength += take;
    this.absolute += take;
    if (this.trailerLength === HASH_BYTES) {
      this.emit();
    }
    return take;
  }

  private emit(): void {
    const hash = createHash("sha256").update(this.header).update(this.body).digest();
    if (!timingSafeEqual(hash, this.trailer)) {
      this.reject("frame checksum mismatch", this.frameStart);
    }
    let value: unknown;
    try {
      value = JSON.parse(UTF8.decode(this.body));
    } catch {
      this.reject("frame is not UTF-8 JSON", this.frameStart + HEADER_BYTES);
    }
    const record: Frame = {
      kind: this.header[0],
      value,
      start: this.frameStart,
      end: this.absolute,
      frameDigest: hash.toString("hex"),
    };
    this.frameStart = this.absolute;
    this.headerLength = 0;
    this.bodyLength = 0;
    this.trailerLength = 0;
    this.body = Buffer.alloc(0);
    this.state = "header";
    this.visit(record);
  }

  push(chunk: Buffer): void {
    if (this.fault) {
      throw this.fault;
    }
    if (this.state === "finished") {
      throw new Error("decoder is closed");
    }
    this.permitBytes(chunk.length);
    let index = 0;
    while (index < chunk.length) {
      if (this.state === "magic") {
        index += this.readMagic(chunk, index);
      } else if (this.state === "header") {
        index += this.readHeader(chunk, index);
      } else if (this.state === "payload") {
        index += this.readPayload(chunk, index);
      } else {
        index += this.readHash(chunk, index);
      }
    }
  }

  finish(): void {
    if (this.fault) {
      throw this.fault;
    }
    if (this.state === "finished") {
      return;
    }
    if (this.state !== "header" || this.offsetOfCurrentFrame() !== 0) {
      this.reject("incomplete package or frame", this.absolute);
    }
    this.state = "finished";
  }
}

export function encodeFrame(kind: Kind, value: unknown): Buffer {
  if (!knownKind(kind)) {
    throw new Error("unknown frame type");
  }
  const json = JSON.stringify(value);
  if (json === undefined) {
    throw new Error("missing frame body");
  }
  const payload = Buffer.from(json);
  if (payload.length > MAX_PAYLOAD) {
    throw new Error("frame payload exceeds byte limit");
  }
  const head = Buffer.alloc(HEADER_BYTES);
  head.writeUInt8(kind);
  head.writeUInt32BE(payload.length, 1);
  const hash = createHash("sha256").update(head).update(payload).digest();
  return Buffer.concat([head, payload, hash]);
}
