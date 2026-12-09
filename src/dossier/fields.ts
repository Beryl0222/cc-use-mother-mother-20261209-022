export function object(data: unknown, subject: string): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(subject + " must be an object");
  }
  return data as Record<string, unknown>;
}

export function keys(data: Record<string, unknown>, allowed: readonly string[], subject: string) {
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) {
      throw new Error(subject + " contains unknown field " + key);
    }
  }
}

export function code(value: unknown, subject: string): string {
  if (typeof value !== "string" || !/^[A-Za-z][0-9A-Za-z_-]{0,47}$/.test(value)) {
    throw new Error(subject + " must be a short identifier");
  }
  return value;
}

export function integer(
  value: unknown,
  subject: string,
  lower = 0,
  upper = 1000000000,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < lower || value > upper) {
    throw new Error(subject + " is outside its supported integer range");
  }
  return value;
}

export function text(value: unknown, subject: string, limit = 160): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > limit || value.trim() === "" ||
    /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error(subject + " must contain display text within its byte limit");
  }
  return value.normalize("NFC");
}

export function appList<T>(
  value: unknown,
  subject: string,
  min: number,
  max: number,
  map: (item: unknown, index: number) => T,
): T[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new Error(subject + " has an invalid item count");
  }
  return value.map(map);
}

export function unique(values: string[], subject: string) {
  if (new Set(values).size !== values.length) {
    throw new Error(subject + " contains duplicate identifiers");
  }
}

export function lex(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

export function digest(value: unknown, subject: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(subject + " must be a SHA-256 digest");
  }
  return value;
}
