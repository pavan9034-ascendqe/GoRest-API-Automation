export interface ApiLogEntry {
  timestamp: string;
  method: string;
  url: string;
  requestHeaders?: Record<string, string>;
  requestBody?: unknown;
  status: number;
  durationMs: number;
  responseHeaders?: Record<string, string>;
  responseBody: unknown;
}

const mask = (v: string) => (v.length > 10 ? `${v.slice(0, 7)}***` : '***');

/**
 * Collects every request/response made during one test. The fixture attaches the log to the HTML
 * report, so a failed test shows the whole API conversation. Tokens are masked: the Authorization
 * header keeps only "Bearer" and the field "value" (a new token, shown once by POST /access-tokens)
 * is replaced.
 */
export class ApiLogger {
  private readonly entries: ApiLogEntry[] = [];

  add(entry: ApiLogEntry): void {
    this.entries.push(entry);
    if (process.env.API_DEBUG === 'true') {
      console.log(`[api] ${entry.method} ${entry.url} -> ${entry.status} (${entry.durationMs} ms)`);
    }
  }

  all(): readonly ApiLogEntry[] {
    return this.entries;
  }

  toJSON(): string {
    return JSON.stringify(
      this.entries,
      (key, value) => {
        if (typeof value !== 'string') return value;
        const k = key.toLowerCase();
        if (k === 'authorization') return value.startsWith('Bearer ') ? 'Bearer ***' : mask(value);
        if (k === 'value' || k === 'ticket') return '***';
        return value;
      },
      2,
    );
  }
}
