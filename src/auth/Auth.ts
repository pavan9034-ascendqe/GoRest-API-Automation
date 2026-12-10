/** How a request authenticates. GoRest v3 takes only a Bearer token in the Authorization header. */
export interface AuthStrategy {
  readonly name: string;
  headers(): Record<string, string>;
}

export const Auth = {
  /** Authorization: Bearer <token>. */
  bearer: (token: string): AuthStrategy => ({ name: 'bearer', headers: () => ({ Authorization: `Bearer ${token}` }) }),
  /** No Authorization header: anonymous access (sample data only, read only, 120 calls a minute per IP). */
  none: (): AuthStrategy => ({ name: 'none', headers: () => ({}) }),
  /** A raw Authorization header value, for negative tests (e.g. a malformed scheme). */
  raw: (value: string): AuthStrategy => ({ name: 'raw', headers: () => ({ Authorization: value }) }),
};
