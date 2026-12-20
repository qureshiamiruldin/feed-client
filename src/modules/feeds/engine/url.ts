/** urllib.parse equivalents used by the url_edit action (urlsplit, parse_qsl, urlencode). */

const decoder = new TextDecoder('utf-8');

/** unquote_plus: '+' -> space, %XX runs decoded as UTF-8 (invalid bytes replaced). */
export function unquotePlus(s: string): string {
  return s.replace(/\+/g, ' ').replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    const bytes = new Uint8Array(run.length / 3);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(run.slice(i * 3 + 1, i * 3 + 3), 16);
    return decoder.decode(bytes);
  });
}

/** quote_plus: keep A-Za-z0-9 _ . - ~, space -> '+', everything else %XX (UTF-8). */
export function quotePlus(s: string): string {
  return encodeURIComponent(s)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/** parse_qsl(keep_blank_values=False) into an insertion-ordered dict (later keys win). */
export function parseQs(query: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of query.split('&')) {
    if (!part) continue;
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const value = part.slice(eq + 1);
    if (!value) continue;
    out.set(unquotePlus(part.slice(0, eq)), unquotePlus(value));
  }
  return out;
}

export interface SplitUrl { base: string; query: string; fragment: string }

/** Splits "scheme://host/path?query#fragment"; the scheme is lower-cased like urlsplit. */
export function splitUrl(url: string): SplitUrl {
  let rest = url;
  let fragment = '';
  const hash = rest.indexOf('#');
  if (hash >= 0) { fragment = rest.slice(hash + 1); rest = rest.slice(0, hash); }
  let query = '';
  const q = rest.indexOf('?');
  if (q >= 0) { query = rest.slice(q + 1); rest = rest.slice(0, q); }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(rest);
  if (scheme) rest = scheme[1]!.toLowerCase() + rest.slice(scheme[1]!.length);
  return { base: rest, query, fragment };
}

export const joinUrl = ({ base, query, fragment }: SplitUrl): string =>
  base + (query ? `?${query}` : '') + (fragment ? `#${fragment}` : '');

export const encodeQs = (params: Map<string, string>): string =>
  [...params].map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join('&');
