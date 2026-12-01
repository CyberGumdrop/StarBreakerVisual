export class PreviewCache {
  private readonly entries = new Map<string, ArrayBuffer>();
  private readonly byteLimit: number;
  private readonly entryLimit: number;
  private bytes = 0;

  constructor(byteLimit: number, entryLimit: number) {
    this.byteLimit = byteLimit;
    this.entryLimit = entryLimit;
  }

  get(key: string): ArrayBuffer | undefined {
    const buffer = this.entries.get(key);
    if (buffer) {
      this.entries.delete(key);
      this.entries.set(key, buffer);
    }
    return buffer;
  }

  set(key: string, buffer: ArrayBuffer): void {
    if (buffer.byteLength > this.byteLimit) return;
    const previous = this.entries.get(key);
    if (previous) {
      this.entries.delete(key);
      this.bytes -= previous.byteLength;
    }
    this.entries.set(key, buffer);
    this.bytes += buffer.byteLength;
    for (const [oldest, entry] of this.entries) {
      if (this.bytes <= this.byteLimit && this.entries.size <= this.entryLimit) break;
      this.entries.delete(oldest);
      this.bytes -= entry.byteLength;
    }
  }
}
