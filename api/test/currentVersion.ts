import type { FastifyInstance } from 'fastify';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;
const UNKNOWN = '0x0000000000000000';
const get = async (app: FastifyInstance, url: string): Promise<J> => (await app.inject({ method: 'GET', url })).json();

/** The URLs whose PUT must carry the row version the screen last read. */
export const VERSIONED = /^\/api\/(customers\/\d+|accounts\/\d+|brands\/\d+|envelopes\/\d+|inserts\/\d+|costing-models\/\d+|postal\/rates\/\d+|reference\/papers\/\d+|reference\/insert-sizes\/\d+)$/;

/** The row version the API is showing for the thing at this URL, found the way the screens find it: through the API's own reads. */
export async function currentVersion(app: FastifyInstance, url: string): Promise<string> {
  const id = Number(url.split('/').pop());
  if (/^\/api\/customers\/\d+$/.test(url) || url.startsWith('/api/costing-models/')) return (await get(app, url)).rowVersion;
  if (url.startsWith('/api/reference/papers/')) return (await get(app, '/api/reference/papers')).papers.find((p: J) => p.id === id)?.rowVersion ?? UNKNOWN;
  if (url.startsWith('/api/reference/insert-sizes/')) return (await get(app, '/api/reference/insert-sizes')).sizes.find((p: J) => p.id === id)?.rowVersion ?? UNKNOWN;
  if (url.startsWith('/api/postal/rates/')) {
    const o = await get(app, '/api/postal');
    for (const p of o.providers) for (const s of p.services) for (const r of s.rates) if (r.id === id) return r.rowVersion;
  }
  const field = url.startsWith('/api/accounts/') ? 'accounts' : url.startsWith('/api/brands/') ? 'brands' : url.startsWith('/api/envelopes/') ? 'envelopes' : 'inserts';
  for (const c of (await get(app, '/api/customers?deleted=1')).rows) {
    const found = (await get(app, `/api/customers/${c.id}`))[field].find((x: J) => x.id === id);
    if (found) return found.rowVersion;
  }
  return UNKNOWN; // a row that does not exist: send a well-formed version so the API gets as far as saying so
}

/** A PUT the way the web sends it: with the version it last read, unless the test supplies one (for example a stale one). */
export async function putVersioned(app: FastifyInstance, url: string, payload: unknown) {
  const body = { ...(payload as object) } as Record<string, unknown>;
  if (VERSIONED.test(url) && !('rowVersion' in body)) body['rowVersion'] = await currentVersion(app, url);
  return app.inject({ method: 'PUT', url, payload: body });
}
