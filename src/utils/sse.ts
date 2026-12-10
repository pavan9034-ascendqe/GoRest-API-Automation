export interface SseEvent {
  id?: string;
  event: string;
  data: string;
}

interface EventWaiter {
  matches?: (event: SseEvent) => boolean;
  resolve: (event: SseEvent) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Minimal streaming SSE parser for Node fetch responses, with bounded event waits. */
export class SseStream {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  private readonly decoder = new TextDecoder();
  private buffer = '';
  private eventName = '';
  private dataLines: string[] = [];
  private lastEventId: string | undefined;
  private retryMs: number | undefined;
  private readonly events: SseEvent[] = [];
  private readonly eventWaiters: EventWaiter[] = [];
  private readonly retryWaiters: Array<{ resolve: (value: number) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private closed = false;
  private failure: Error | undefined;

  constructor(body: ReadableStream<Uint8Array>, private readonly controller: AbortController) {
    this.reader = body.getReader();
    void this.readLoop();
  }

  async waitForRetry(timeoutMs = 5000): Promise<number> {
    if (this.retryMs !== undefined) return this.retryMs;
    if (this.failure) throw this.failure;
    return new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.retryWaiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) this.retryWaiters.splice(index, 1);
        reject(new Error(`Timed out waiting for SSE retry line after ${timeoutMs} ms`));
      }, timeoutMs);
      this.retryWaiters.push({ resolve, reject, timer });
    });
  }

  async waitForEvent(eventName: string, timeoutMs = 5000): Promise<SseEvent> {
    return this.waitForMatchingEvent((event) => event.event === eventName, `event "${eventName}"`, timeoutMs);
  }

  async waitForAnyEvent(eventNames: string[], timeoutMs = 5000): Promise<SseEvent> {
    return this.waitForMatchingEvent((event) => eventNames.includes(event.event), `one of ${eventNames.join(', ')}`, timeoutMs);
  }

  private async waitForMatchingEvent(matches: (event: SseEvent) => boolean, description: string, timeoutMs: number): Promise<SseEvent> {
    const queuedIndex = this.events.findIndex(matches);
    if (queuedIndex >= 0) return this.events.splice(queuedIndex, 1)[0];
    if (this.failure) throw this.failure;
    if (this.closed) throw new Error('SSE stream is closed');

    return new Promise<SseEvent>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.eventWaiters.findIndex((waiter) => waiter.resolve === resolve);
        if (index >= 0) this.eventWaiters.splice(index, 1);
        reject(new Error(`Timed out waiting for SSE ${description} after ${timeoutMs} ms`));
      }, timeoutMs);
      this.eventWaiters.push({ matches, resolve, reject, timer });
    });
  }

  async expectNoEvent(eventName: string, durationMs: number): Promise<void> {
    if (this.events.some((event) => event.event === eventName)) {
      const index = this.events.findIndex((event) => event.event === eventName);
      const [event] = this.events.splice(index, 1);
      throw new Error(`Unexpected queued SSE event "${eventName}": ${event.data}`);
    }
    if (this.failure) throw this.failure;
    if (this.closed) throw new Error('SSE stream is closed');
    await new Promise<void>((resolve, reject) => {
      const onEvent = (event: SseEvent): void => {
        clearTimeout(timer);
        reject(new Error(`Unexpected SSE event "${eventName}": ${event.data}`));
      };
      const timer = setTimeout(() => {
        const index = this.eventWaiters.findIndex((waiter) => waiter.resolve === onEvent);
        if (index >= 0) this.eventWaiters.splice(index, 1);
        resolve();
      }, durationMs);
      this.eventWaiters.push({ matches: (event) => event.event === eventName, resolve: onEvent, reject: (error) => { clearTimeout(timer); reject(error); }, timer });
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.controller.abort();
    await this.reader.cancel().catch(() => undefined);
    const error = new Error('SSE stream is closed');
    for (const waiter of this.eventWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    for (const waiter of this.retryWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }

  private async readLoop(): Promise<void> {
    try {
      while (!this.closed) {
        const { value, done } = await this.reader.read();
        if (done) break;
        this.buffer += this.decoder.decode(value, { stream: true });
        this.processLines(false);
      }
      this.buffer += this.decoder.decode();
      this.processLines(true);
      if (!this.closed) this.fail(new Error('SSE response ended before the stream was closed'));
    } catch (error) {
      if (!this.closed) this.fail(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private processLines(flush: boolean): void {
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.processLine(line);
      newline = this.buffer.indexOf('\n');
    }
    if (flush && this.buffer.length) {
      const line = this.buffer.endsWith('\r') ? this.buffer.slice(0, -1) : this.buffer;
      this.buffer = '';
      this.processLine(line);
    }
  }

  private processLine(line: string): void {
    if (line === '') {
      this.dispatchEvent();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') this.eventName = value;
    else if (field === 'data') this.dataLines.push(value);
    else if (field === 'id' && !value.includes('\0')) this.lastEventId = value;
    else if (field === 'retry' && /^\d+$/.test(value)) {
      this.retryMs = Number(value);
      for (const waiter of this.retryWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve(this.retryMs);
      }
    }
  }

  private dispatchEvent(): void {
    if (!this.dataLines.length && !this.eventName) return;
    const event: SseEvent = {
      ...(this.lastEventId === undefined ? {} : { id: this.lastEventId }),
      event: this.eventName || 'message',
      data: this.dataLines.join('\n'),
    };
    this.eventName = '';
    this.dataLines = [];
    const waiterIndex = this.eventWaiters.findIndex((waiter) => waiter.matches?.(event) ?? false);
    if (waiterIndex < 0) {
      this.events.push(event);
      return;
    }
    const [waiter] = this.eventWaiters.splice(waiterIndex, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(event);
  }

  private fail(error: Error): void {
    this.failure = error;
    for (const waiter of this.eventWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    for (const waiter of this.retryWaiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
  }
}
