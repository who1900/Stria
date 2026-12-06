// Keep investigation URLs and visitor IPs away from token issuers. Only two
// provider CDNs, raster bytes, no redirects, no credentials or arbitrary paths.
export function trustedImage(input: unknown): string | undefined {
  if (typeof input !== 'string' || input.length > 600) return;
  if (/^https:\/\/assets\.geckoterminal\.com\/[a-zA-Z0-9_-]+(?:\?\d+)?$/.test(input)) return input;
  if (
    /^https:\/\/(coin-images|assets)\.coingecko\.com\/coins\/images\/\d+\/(large|small|thumb|standard|original)\/[\w().%+~-]+\.(png|jpe?g|webp)(?:\?\d+)?$/i.test(
      input,
    ) &&
    !/%(?![a-f0-9]{2})|%2f|%5c/i.test(input)
  )
    return input;
}
type ImageData = { type: string; bytes: Buffer };
const pending = new Map<string, Promise<ImageData | undefined>>();
async function read(url: string): Promise<ImageData | undefined> {
  const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(4500) });
  const limit = 1024 * 1024;
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > limit) {
    await res.body?.cancel();
    return;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > limit) return;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const type =
    bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
      ? 'image/png'
      : bytes.subarray(0, 3).toString('hex') === 'ffd8ff'
        ? 'image/jpeg'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          ? 'image/webp'
          : undefined;
  if (type) return { type, bytes };
}
async function download(url: string) {
  if (url.startsWith('https://assets.geckoterminal.com/')) return read(url).catch(() => undefined);
  const small = url
    .replace(/\/(large|standard|original)\//, '/small/')
    .replace('coin-images.coingecko.com', 'assets.coingecko.com');
  return (await read(small).catch(() => undefined)) ?? read(url).catch(() => undefined);
}
export function tokenImage(input: unknown) {
  const url = trustedImage(input);
  if (!url) return;
  let task = pending.get(url);
  if (!task) {
    task = download(url).finally(() => pending.delete(url));
    pending.set(url, task);
  }
  return task;
}
