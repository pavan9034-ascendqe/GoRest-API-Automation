/** Typed, already-parsed HTTP response returned by every API client method. */
export interface ApiResponse<T = unknown> {
  status: number;
  /** Parsed body: JSON when the body is JSON, otherwise the raw text (XML, plain-text errors). */
  body: T;
  /** The raw response text, always available (useful for XML and plain-text bodies). */
  text: string;
  headers: Record<string, string>;
  durationMs: number;
  url: string;
  method: string;
}
