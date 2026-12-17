import { lookup as dnsLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { decodeHtmlEntities } from '../engine/sanitizer.js';

const MAX_FETCH_IMAGES = 8;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const PER_IMAGE_TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 2;

const IMG_TAG_RE = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi;
const BARE_URL_RE = /https?:\/\/[^\s"'<>()[\]]+/gi;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp)(?:$|[?#])/i;
const KNOWN_EDU_IMAGE_HOST_RE = /(?:^|\.)edu-image\.nosdn\.127\.net$/i;

export type ImageFetchFn = (url: string, init: RequestInit) => Promise<Response>;
export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface PreparedTikuImages {
  images: string[];
  suggestionTitle: string;
  suggestionOptions: string[];
  urlToToken: Map<string, string>;
  tokenToOptionIndex: Map<string, number>;
}

/**
 * Replaces `<img src="URL">` tags with their raw URL text so HTML stripping
 * preserves image identity for normalization, caching, and sync.
 */
export function preserveImgSrcUrls(raw: string): string {
  if (!raw || !raw.includes('<')) return raw;
  return raw.replace(IMG_TAG_RE, (_full, g1: string | undefined, g2: string | undefined, g3: string | undefined) => {
    const src = decodeHtmlEntities((g1 ?? g2 ?? g3 ?? '').trim());
    return src ? ` ${src} ` : ' ';
  });
}

function isLikelyImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    if (IMAGE_EXT_RE.test(u.pathname) || IMAGE_EXT_RE.test(rawUrl)) return true;
    if (KNOWN_EDU_IMAGE_HOST_RE.test(u.hostname)) return true;
    if (/nosdn\.127\.net$/i.test(u.hostname) && u.search.toLowerCase().includes('imageview')) return true;
    return false;
  } catch {
    return false;
  }
}

export function extractImageUrlsFromText(raw: string): string[] {
  if (!raw) return [];
  const found: string[] = [];
  const seen = new Set<string>();

  const pushIfValid = (candidate: string, fromImgTag: boolean): void => {
    const cleaned = decodeHtmlEntities(candidate.trim()).replace(/[),.;，。]+$/, '');
    if (!cleaned || seen.has(cleaned)) return;
    try {
      const u = new URL(cleaned);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      if (fromImgTag || isLikelyImageUrl(cleaned)) {
        seen.add(cleaned);
        found.push(cleaned);
      }
    } catch {
      // ignore invalid URL
    }
  };

  for (const m of raw.matchAll(IMG_TAG_RE)) {
    const src = m[1] ?? m[2] ?? m[3] ?? '';
    pushIfValid(src, true);
  }
  for (const m of raw.matchAll(BARE_URL_RE)) {
    pushIfValid(m[0], false);
  }

  return found;
}

export function isTunFakeIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (isIP(ip) === 4) {
    const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
    return parts.length === 4 && parts[0] === 198 && (parts[1] === 18 || parts[1] === 19);
  }
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4Mapped?.[1]) {
    return isTunFakeIp(v4Mapped[1]);
  }
  return false;
}

export function isPrivateOrReservedIp(ipRaw: string): boolean {
  const ip = ipRaw.trim().replace(/^\[|\]$/g, '').toLowerCase();
  const family = isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts as [number, number, number, number];
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
    if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
    return false;
  }

  if (family === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 address ::ffff:a.b.c.d
    const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4Mapped?.[1]) {
      return isPrivateOrReservedIp(v4Mapped[1]);
    }
    // IPv4-mapped hex form ::ffff:xxxx:xxxx
    const v4HexMapped = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (v4HexMapped?.[1] && v4HexMapped[2]) {
      const hi = Number.parseInt(v4HexMapped[1], 16);
      const lo = Number.parseInt(v4HexMapped[2], 16);
      return isPrivateOrReservedIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
    }
    const firstHextet = ip.split(':')[0] ?? '';
    const firstNum = Number.parseInt(firstHextet || '0', 16);
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
    if ((firstNum & 0xfe00) === 0xfc00) return true;
    if ((firstNum & 0xffc0) === 0xfe80) return true;
    if ((firstNum & 0xff00) === 0xff00) return true;
    return false;
  }

  return true;
}

export async function assertSafePublicImageUrl(
  rawUrl: string,
  lookupImpl: DnsLookupFn = (host) => dnsLookup(host, { all: true })
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效图片 URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`禁止的图片协议: ${parsed.protocol}`);
  }

  const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa')
  ) {
    throw new Error(`拒绝访问本地或内网域名: ${hostname}`);
  }

  if (isIP(hostname) !== 0) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`拒绝访问私网/回环 IP: ${hostname}`);
    }
    return parsed;
  }

  // Reject single-label intranet hostnames (e.g. http://redis/..., http://metadata/...)
  if (!hostname.includes('.')) {
    throw new Error(`拒绝访问无域名后缀的内网主机: ${hostname}`);
  }

  const records = await lookupImpl(hostname);
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error(`无法解析图片主机: ${hostname}`);
  }
  for (const rec of records) {
    // Allow RFC 2544 198.18.0.0/15 TUN Fake-IP (Clash / Mihomo / sing-box) ONLY for
    // DNS-resolved public domains (literal http://198.18.x.x remains blocked above).
    if (isTunFakeIp(rec.address)) {
      continue;
    }
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`域名解析到私网/回环 IP (${rec.address})，已拦截`);
    }
  }

  return parsed;
}

function detectImageMime(contentType: string | null, buf: Buffer): string | null {
  const ct = (contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (/^image\/(?:png|jpeg|jpg|webp|gif|bmp)$/.test(ct)) {
    return ct === 'image/jpg' ? 'image/jpeg' : ct;
  }
  if (buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
  }
  return null;
}

async function fetchSinglePublicImage(
  initialUrl: string,
  options?: {
    fetchImpl?: ImageFetchFn;
    lookupImpl?: DnsLookupFn;
    timeoutMs?: number;
  }
): Promise<string | null> {
  const fetchFn: ImageFetchFn = options?.fetchImpl ?? ((u, init) => fetch(u, init));
  const lookupFn: DnsLookupFn = options?.lookupImpl ?? ((host) => dnsLookup(host, { all: true }));
  const timeoutMs = options?.timeoutMs ?? PER_IMAGE_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Image fetch timeout')), timeoutMs);

  try {
    let currentUrl = initialUrl;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      await assertSafePublicImageUrl(currentUrl, lookupFn);
      const res = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'image/*,*/*;q=0.8',
          'User-Agent': 'OCS-Answer/1.0'
        }
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location || hop === MAX_REDIRECTS) return null;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      if (!res.ok) return null;

      const contentLen = Number(res.headers.get('content-length') ?? '0');
      if (Number.isFinite(contentLen) && contentLen > MAX_IMAGE_BYTES) {
        return null;
      }

      const arrBuf = await res.arrayBuffer();
      if (arrBuf.byteLength === 0 || arrBuf.byteLength > MAX_IMAGE_BYTES) {
        return null;
      }

      const buf = Buffer.from(arrBuf);
      const mime = detectImageMime(res.headers.get('content-type'), buf);
      if (!mime) return null;

      return `data:${mime};base64,${buf.toString('base64')}`;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function replaceUrlsWithTokens(raw: string, urlToToken: Map<string, string>): string {
  if (!raw || urlToToken.size === 0) return raw;
  // First replace <img ... src="URL" ...> tags cleanly with their token
  let out = raw.replace(
    IMG_TAG_RE,
    (full, g1: string | undefined, g2: string | undefined, g3: string | undefined) => {
      const src = decodeHtmlEntities((g1 ?? g2 ?? g3 ?? '').trim());
      const token = urlToToken.get(src);
      return token ?? full;
    }
  );
  // Then replace any bare URLs
  for (const [url, token] of urlToToken.entries()) {
    if (out.includes(url)) {
      out = out.split(url).join(token);
    }
  }
  return out;
}

function isObviouslyPrivateUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host.endsWith('.home.arpa')
    ) {
      return true;
    }
    if (isIP(host) !== 0) {
      return isPrivateOrReservedIp(host);
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * Builds deterministic `[图片1]..[图片N]` option index mapping without network fetch
 * (useful on cacheOnly hits where question_bank already holds `[图片N]` tokens).
 * Prefers stored `cachedOptions` tokens when present, falling back to public URL order.
 */
export function buildStaticOptionImageTokenMap(
  question: string,
  options: string[],
  cachedOptions?: string[]
): Map<string, number> {
  const tokenToOptionIndex = new Map<string, number>();

  // 1. Authoritative: bank item's own stored option tokens (e.g. ["[图片2]","[图片3]","[图片4]","[图片5]"])
  if (Array.isArray(cachedOptions) && cachedOptions.length > 0) {
    cachedOptions.forEach((opt, idx) => {
      const m = String(opt).trim().match(/\[图片\d+\]/);
      if (m && !tokenToOptionIndex.has(m[0])) {
        tokenToOptionIndex.set(m[0], idx);
      }
    });
    if (tokenToOptionIndex.size > 0) {
      return tokenToOptionIndex;
    }
  }

  // 2. Fallback: deterministic public image URL order (ignoring obviously private/SSRF URLs)
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();
  const addUrl = (u: string) => {
    if (!seen.has(u) && !isObviouslyPrivateUrl(u) && uniqueUrls.length < MAX_FETCH_IMAGES) {
      seen.add(u);
      uniqueUrls.push(u);
    }
  };
  for (const u of extractImageUrlsFromText(question)) addUrl(u);

  options.forEach((opt, idx) => {
    const optUrls = extractImageUrlsFromText(opt);
    for (const u of optUrls) {
      addUrl(u);
      const tokenIdx = uniqueUrls.indexOf(u) + 1;
      if (tokenIdx > 0 && !tokenToOptionIndex.has(`[图片${tokenIdx}]`)) {
        tokenToOptionIndex.set(`[图片${tokenIdx}]`, idx);
      }
    }
  });
  return tokenToOptionIndex;
}

/**
 * Scans TikuAdapter question & options for public image URLs, fetches up to 8 images
 * safely (SSRF guarded, 4s timeout, 5MB limit), converts them to base64 data URLs,
 * and synthesizes `[图片1]..[图片N]` suggestion fields for Vision OCR + SymPy.
 */
export async function fetchAndPrepareTikuImages(input: {
  question: string;
  options: string[];
  fetchImpl?: ImageFetchFn;
  lookupImpl?: DnsLookupFn;
  timeoutMs?: number;
}): Promise<PreparedTikuImages> {
  const uniqueUrls: string[] = [];
  const seen = new Set<string>();
  const addUrl = (u: string) => {
    if (!seen.has(u) && uniqueUrls.length < MAX_FETCH_IMAGES) {
      seen.add(u);
      uniqueUrls.push(u);
    }
  };

  for (const u of extractImageUrlsFromText(input.question)) addUrl(u);
  for (const opt of input.options) {
    for (const u of extractImageUrlsFromText(opt)) addUrl(u);
  }

  if (uniqueUrls.length === 0) {
    return {
      images: [],
      suggestionTitle: '',
      suggestionOptions: [],
      urlToToken: new Map(),
      tokenToOptionIndex: new Map()
    };
  }

  const fetched = await Promise.all(
    uniqueUrls.map(async (url) => ({
      url,
      dataUrl: await fetchSinglePublicImage(url, {
        fetchImpl: input.fetchImpl,
        lookupImpl: input.lookupImpl,
        timeoutMs: input.timeoutMs
      })
    }))
  );

  const images: string[] = [];
  const urlToToken = new Map<string, string>();
  for (const item of fetched) {
    if (item.dataUrl) {
      images.push(item.dataUrl);
      urlToToken.set(item.url, `[图片${images.length}]`);
    }
  }

  if (images.length === 0) {
    return {
      images: [],
      suggestionTitle: '',
      suggestionOptions: [],
      urlToToken,
      tokenToOptionIndex: new Map()
    };
  }

  const suggestionTitle = replaceUrlsWithTokens(input.question, urlToToken);
  const suggestionOptions = input.options.map((opt) => replaceUrlsWithTokens(opt, urlToToken));

  const tokenToOptionIndex = new Map<string, number>();
  input.options.forEach((opt, idx) => {
    for (const u of extractImageUrlsFromText(opt)) {
      const tok = urlToToken.get(u);
      if (tok && !tokenToOptionIndex.has(tok)) {
        tokenToOptionIndex.set(tok, idx);
      }
    }
  });

  return {
    images,
    suggestionTitle,
    suggestionOptions,
    urlToToken,
    tokenToOptionIndex
  };
}
