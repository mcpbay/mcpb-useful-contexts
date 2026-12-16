import type { IOutputSink } from "./files.ts";

/** Batches small text tokens into UTF-8 chunks before writing to an output sink. */
export class TextSinkWriter {
  readonly #sink: IOutputSink;
  readonly #flushAt: number;
  #pending = "";
  #bytes = 0;
  readonly encoder = new TextEncoder();

  constructor(sink: IOutputSink, flushAt = 64 * 1024) {
    this.#sink = sink;
    this.#flushAt = flushAt;
  }

  write(text: string): void {
    if (text.length === 0) return;
    this.#pending += text;
    this.#bytes += text.length;
    if (this.#bytes >= this.#flushAt) this.flush();
  }

  writeBytes(bytes: Uint8Array): void {
    this.flush();
    this.#sink.write(bytes);
  }

  flush(): void {
    if (this.#pending.length > 0) {
      this.#sink.write(this.encoder.encode(this.#pending));
      this.#pending = "";
      this.#bytes = 0;
    }
  }
}

/** Sink that validates formatting without retaining output. */
export const DISCARD_SINK: IOutputSink = {
  write(_chunk: Uint8Array) {
    // intentionally discarded
  },
};
