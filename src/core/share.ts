/** The migration travels in the URL fragment, which browsers never send to a server. */
export function encodeShare(sql: string): string {
  const bytes = new TextEncoder().encode(sql);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return '#sql=' + btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeShare(hash: string): string | null {
  const match = /^#sql=([A-Za-z0-9_-]+)$/.exec(hash);
  if (!match) return null;
  try {
    const binary = atob(match[1]!.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}
