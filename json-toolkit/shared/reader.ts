/** Byte-oriented input used by the streaming JSON parser. */
export class ByteInput {
  #buf: Uint8Array;
  #pos = 0;
  #len = 0;
  #file: Deno.FsFile | null = null;
  #eof = false;
  #offset = 0;
  #line = 1;
  #column = 0;

  private constructor(file: Deno.FsFile | null, bytes: Uint8Array | null, chunkSize: number) {
    this.#file = file;
    this.#buf = bytes ?? new Uint8Array(chunkSize);
    this.#len = bytes ? bytes.length : 0;
  }

  static fromFile(path: string, chunkSize = 64 * 1024): ByteInput {
    const file = Deno.openSync(path, { read: true });
    return new ByteInput(file, null, chunkSize);
  }

  static fromBytes(bytes: Uint8Array): ByteInput {
    return new ByteInput(null, bytes, Math.max(bytes.length, 1));
  }

  get offset(): number {
    return this.#offset;
  }

  get line(): number {
    return this.#line;
  }

  get column(): number {
    return this.#column;
  }

  close(): void {
    if (this.#file !== null) {
      try {
        this.#file.close();
      } finally {
        this.#file = null;
      }
    }
  }

  #fill(): boolean {
    if (this.#eof) return false;
    if (this.#file === null) return false;

    while (true) {
      const read = this.#file.readSync(this.#buf);
      if (read === null || read === undefined || read === 0) {
        this.#eof = true;
        return false;
      }
      if (read > 0) {
        this.#pos = 0;
        this.#len = read;
        return true;
      }
    }
  }

  peek(): number {
    if (this.#pos >= this.#len) {
      if (!this.#fill()) return -1;
    }
    return this.#buf[this.#pos]!;
  }

  next(): number {
    const byte = this.peek();
    if (byte < 0) return -1;
    this.#pos++;
    this.#offset++;
    if (byte === 0x0a) {
      this.#line++;
      this.#column = 0;
    } else {
      this.#column++;
    }
    return byte;
  }

  /** Resets the column after consuming a UTF-8 BOM (keeps line and byte offset). */
  resetColumn(): void {
    this.#column = 0;
  }
}

/** Reads an exact byte range from a file. Used for small formatting inspections. */
export function readFileRangeSync(path: string, start: number, end: number): Uint8Array {
  const length = Math.max(0, end - start);
  const buffer = new Uint8Array(length);
  if (length === 0) return buffer;
  const file = Deno.openSync(path, { read: true });
  try {
    let readTotal = 0;
    file.seekSync(start, Deno.SeekMode.Start);
    while (readTotal < length) {
      const read = file.readSync(buffer.subarray(readTotal));
      if (read === null || read === 0) break;
      readTotal += read;
    }
    return readTotal === length ? buffer : buffer.subarray(0, readTotal);
  } finally {
    file.close();
  }
}
