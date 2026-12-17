import type {
  WebSearchEngine,
  WebSearchResultItem,
  WebSearchTestResult
} from '@ocs-answer/shared';
import { decodeHtmlEntities, stripHtml } from '../engine/sanitizer.js';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface WebSearchParams {
  query: string;
  engine: WebSearchEngine;
  apiKey?: string;
  baseUrl?: string;
  maxResults?: number;
  timeoutMs?: number;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function extractHost(url: string, fallback: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return fallback;
  }
}

export function buildSearchQuery(rawQuestion: string): string {
  const cleaned = stripHtml(rawQuestion)
    .replace(/\[图片\d+\]/g, ' ')
    .replace(/^\s*(?:【[^】]{1,12}】|\[[^\]]{1,12}\]|\([^)]{1,12}\)|（[^）]{1,12}）)\s*/g, '')
    .replace(/^\s*\d{1,4}\s*[.、．)）]\s*/, '')
    .replace(/_{2,}|\(\s*\)|（\s*）/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 140);
}

function dedupeResults(items: WebSearchResultItem[], maxResults: number): WebSearchResultItem[] {
  const seen = new Set<string>();
  const out: WebSearchResultItem[] = [];
  for (const item of items) {
    if (!item.title && !item.snippet) continue;
    const key = (item.url || item.title).toLowerCase().trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title: item.title.trim().slice(0, 180),
      url: item.url.trim(),
      snippet: item.snippet.replace(/\s+/g, ' ').trim().slice(0, 360),
      source: item.source.trim() || extractHost(item.url, 'web')
    });
    if (out.length >= maxResults) break;
  }
  return out;
}

export function parseBingHtml(html: string, limit: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const blockRe = /<li\s+class="b_algo"[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(html)) !== null && results.length < limit) {
    const block = match[1] ?? '';
    const linkMatch = block.match(/<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch?.[1] || !linkMatch[2]) continue;

    const url = decodeHtmlEntities(linkMatch[1]);
    const title = stripHtml(linkMatch[2]);
    if (!title || !/^https?:\/\//i.test(url)) continue;

    const pMatch =
      block.match(/<p[^>]*>([\s\S]*?)<\/p>/i) ??
      block.match(/<div\s+class="b_caption"[^>]*>([\s\S]*?)<\/div>/i);
    const snippet = pMatch?.[1] ? stripHtml(pMatch[1]) : '';
    if (!snippet && !title) continue;

    results.push({
      title,
      url,
      snippet: snippet || title,
      source: extractHost(url, 'bing')
    });
  }
  return results;
}

export function parseDuckDuckGoHtml(html: string, limit: number): WebSearchResultItem[] {
  const results: WebSearchResultItem[] = [];
  const blockRe = /<div[^>]*class="[^"]*result__body[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRe.exec(html)) !== null && results.length < limit) {
    const block = match[1] ?? '';
    const linkMatch = block.match(/<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch?.[1] || !linkMatch[2]) continue;

    let url = decodeHtmlEntities(linkMatch[1]);
    // Unwrap DuckDuckGo uddg redirect if present
    try {
      const parsedUrl = new URL(url, 'https://duckduckgo.com');
      const uddg = parsedUrl.searchParams.get('uddg');
      if (uddg && /^https?:\/\//i.test(uddg)) {
        url = uddg;
      }
    } catch {
      // keep raw
    }

    const title = stripHtml(linkMatch[2]);
    const snipMatch = block.match(/<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const snippet = stripHtml(snipMatch?.[1] ?? snipMatch?.[2] ?? '');
    if (!title) continue;

    results.push({
      title,
      url,
      snippet: snippet || title,
      source: extractHost(url, 'duckduckgo')
    });
  }
  return results;
}

export class WebSearchService {
  constructor(private readonly fetchFn: FetchLike = globalThis.fetch.bind(globalThis)) {}

  async search(params: WebSearchParams, parentSignal?: AbortSignal): Promise<WebSearchTestResult> {
    const startedAt = Date.now();
    const query = params.query.trim();
    const maxResults = Math.min(8, Math.max(1, params.maxResults ?? 4));
    const timeoutMs = Math.min(15000, Math.max(1500, params.timeoutMs ?? 5000));

    if (!query) {
      return {
        ok: false,
        engine: params.engine,
        query: '',
        latencyMs: 0,
        results: [],
        error: '检索关键词为空'
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error(`联网检索超时 (${timeoutMs}ms)`)),
      timeoutMs
    );
    const onParentAbort = () => controller.abort(parentSignal?.reason);
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });

    try {
      let results: WebSearchResultItem[] = [];
      switch (params.engine) {
        case 'free-web':
          results = await this.searchFreeWeb(query, maxResults, controller.signal);
          break;
        case 'bocha':
          results = await this.searchBocha(query, params.apiKey ?? '', params.baseUrl, maxResults, controller.signal);
          break;
        case 'tavily':
          results = await this.searchTavily(query, params.apiKey ?? '', params.baseUrl, maxResults, controller.signal);
          break;
        case 'searxng':
          results = await this.searchSearxng(query, params.baseUrl ?? '', params.apiKey ?? '', maxResults, controller.signal);
          break;
      }

      const clean = dedupeResults(results, maxResults);
      return {
        ok: clean.length > 0,
        engine: params.engine,
        query,
        latencyMs: Date.now() - startedAt,
        results: clean,
        ...(clean.length === 0 ? { error: '未检索到相关公开参考内容' } : {})
      };
    } catch (err) {
      return {
        ok: false,
        engine: params.engine,
        query,
        latencyMs: Date.now() - startedAt,
        results: [],
        error: err instanceof Error ? err.message : String(err)
      };
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onParentAbort);
    }
  }

  private async searchFreeWeb(
    query: string,
    maxResults: number,
    signal: AbortSignal
  ): Promise<WebSearchResultItem[]> {
    const bingUrl = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&ensearch=0&count=${maxResults + 2}`;
    const wikiUrl = `https://zh.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&utf8=&format=json&srlimit=${Math.min(3, maxResults)}`;

    const [bingRes, wikiRes] = await Promise.allSettled([
      this.fetchFn(bingUrl, {
        headers: {
          'User-Agent': DEFAULT_UA,
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.7'
        },
        signal
      }).then(async (r) => {
        if (!r.ok) return [];
        const html = await r.text();
        return parseBingHtml(html, maxResults);
      }),
      this.fetchFn(wikiUrl, {
        headers: {
          'User-Agent': 'OCS-Answer/1.0 (local study workbench)',
          Accept: 'application/json'
        },
        signal
      }).then(async (r) => {
        if (!r.ok) return [];
        const data = (await r.json()) as {
          query?: { search?: Array<{ title?: string; snippet?: string }> };
        };
        const items = data.query?.search ?? [];
        return items
          .filter((it) => Boolean(it.title))
          .map((it) => ({
            title: String(it.title),
            url: `https://zh.wikipedia.org/wiki/${encodeURIComponent(String(it.title))}`,
            snippet: stripHtml(String(it.snippet ?? '')),
            source: 'zh.wikipedia.org'
          }));
      })
    ]);

    const combined: WebSearchResultItem[] = [];
    if (bingRes.status === 'fulfilled') combined.push(...bingRes.value);
    if (wikiRes.status === 'fulfilled') combined.push(...wikiRes.value);

    if (combined.length > 0) {
      return dedupeResults(combined, maxResults);
    }

    // DuckDuckGo HTML fallback when both Bing and Wikipedia fail or return empty
    try {
      const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
      const ddgRes = await this.fetchFn(ddgUrl, {
        headers: { 'User-Agent': DEFAULT_UA, 'Accept-Language': 'zh-CN,zh;q=0.9' },
        signal
      });
      if (ddgRes.ok) {
        const html = await ddgRes.text();
        return parseDuckDuckGoHtml(html, maxResults);
      }
    } catch {
      // Swallow fallback failure cleanly
    }
    return [];
  }

  private async searchBocha(
    query: string,
    apiKey: string,
    baseUrl: string | undefined,
    maxResults: number,
    signal: AbortSignal
  ): Promise<WebSearchResultItem[]> {
    if (!apiKey.trim()) {
      throw new Error('Bocha 联网搜索需要配置 Web Search API Key');
    }
    const url = (baseUrl || 'https://api.bochaai.com/v1/web-search').trim();
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify({
        query,
        count: maxResults,
        summary: true,
        freshness: 'noLimit'
      }),
      signal
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Bocha API HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      data?: {
        webPages?: {
          value?: Array<{
            name?: string;
            url?: string;
            summary?: string;
            snippet?: string;
            siteName?: string;
          }>;
        };
      };
    };

    const list = json.data?.webPages?.value ?? [];
    return list.map((item) => ({
      title: String(item.name ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.summary || item.snippet || ''),
      source: String(item.siteName || extractHost(String(item.url ?? ''), 'bocha'))
    }));
  }

  private async searchTavily(
    query: string,
    apiKey: string,
    baseUrl: string | undefined,
    maxResults: number,
    signal: AbortSignal
  ): Promise<WebSearchResultItem[]> {
    if (!apiKey.trim()) {
      throw new Error('Tavily 联网搜索需要配置 Web Search API Key');
    }
    const url = (baseUrl || 'https://api.tavily.com/search').trim();
    const res = await this.fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey.trim(),
        query,
        max_results: maxResults,
        search_depth: 'basic',
        include_answer: true
      }),
      signal
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Tavily API HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      answer?: string;
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
      }>;
    };

    const out: WebSearchResultItem[] = [];
    if (json.answer && json.answer.trim()) {
      out.push({
        title: 'Tavily 综合摘要',
        url: '',
        snippet: json.answer.trim(),
        source: 'tavily'
      });
    }
    for (const item of json.results ?? []) {
      out.push({
        title: String(item.title ?? ''),
        url: String(item.url ?? ''),
        snippet: String(item.content ?? ''),
        source: extractHost(String(item.url ?? ''), 'tavily')
      });
    }
    return out;
  }

  private async searchSearxng(
    query: string,
    baseUrl: string,
    apiKey: string,
    maxResults: number,
    signal: AbortSignal
  ): Promise<WebSearchResultItem[]> {
    const trimmedBase = baseUrl.trim().replace(/\/+$/, '');
    if (!trimmedBase) {
      throw new Error('SearXNG 需要配置自定义服务地址 (webSearchBaseUrl)');
    }
    const endpoint = trimmedBase.endsWith('/search')
      ? `${trimmedBase}?format=json&q=${encodeURIComponent(query)}&language=zh-CN`
      : `${trimmedBase}/search?format=json&q=${encodeURIComponent(query)}&language=zh-CN`;

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (apiKey.trim()) {
      headers.Authorization = `Bearer ${apiKey.trim()}`;
    }

    const res = await this.fetchFn(endpoint, { headers, signal });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`SearXNG HTTP ${res.status}: ${text.slice(0, 200)}`);
    }

    const json = (await res.json()) as {
      results?: Array<{
        title?: string;
        url?: string;
        content?: string;
        engine?: string;
      }>;
    };

    return (json.results ?? []).slice(0, maxResults).map((item) => ({
      title: String(item.title ?? ''),
      url: String(item.url ?? ''),
      snippet: String(item.content ?? ''),
      source: String(item.engine || extractHost(String(item.url ?? ''), 'searxng'))
    }));
  }
}
