import type {
  AppSettings,
  AppSettingsUpdateInput,
  BankCreateInput,
  BankDeduplicateResult,
  BankImportInput,
  BankImportResult,
  BankItem,
  BankListResponse,
  BankReanswerInput,
  BankReanswerResult,
  BankUpdateInput,
  DashboardStats,
  HealthStatus,
  MathSandboxStatus,
  MathTestInput,
  MathTestResult,
  OcsConfigGenerateInput,
  OcsConfigResponse,
  OcsConfigValidateResult,
  OcsQueryResponse,
  PlaygroundTestInput,
  PlaygroundTraceResult,
  ProviderCreateInput,
  ProviderDto,
  ProviderModelsResult,
  ProviderPreset,
  ProviderTestResult,
  ProviderUpdateInput,
  QueryLogItem,
  QueryLogListResponse,
  TikuAdapterSearchRequest,
  TikuAdapterSearchResponse,
  WebSearchTestInput,
  WebSearchTestResult,
} from '@ocs-answer/shared';

export class ApiError extends Error {
  status: number;
  details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(path, {
    ...init,
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }

  if (!res.ok) {
    const errObj =
      parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    const msg =
      (errObj && typeof errObj.error === 'string' && errObj.error) ||
      (errObj && typeof errObj.message === 'string' && errObj.message) ||
      `请求失败（HTTP ${res.status}）`;
    throw new ApiError(msg, res.status, errObj?.details);
  }

  return parsed as T;
}

function buildQuery(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const sp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') continue;
    sp.set(key, String(val));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export const api = {
  // Health & Stats
  getHealth: () => request<HealthStatus>('/api/health'),
  getStats: () => request<DashboardStats>('/api/stats'),

  // OCS Bridge & Config
  getOcsConfig: (params?: Partial<OcsConfigGenerateInput>) =>
    request<OcsConfigResponse>(
      `/api/ocs/config${buildQuery({
        name: params?.name,
        host: params?.host,
        port: params?.port,
        protocol: params?.protocol,
        method: params?.method,
        requestType: params?.requestType,
        includeToken: params?.includeToken,
        includeMultimodal: params?.includeMultimodal,
        homepage: params?.homepage,
      })}`,
    ),

  generateOcsConfig: (input: Partial<OcsConfigGenerateInput>) =>
    request<OcsConfigResponse>('/api/ocs/config', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  validateOcsConfig: (jsonText: string) =>
    request<OcsConfigValidateResult>('/api/ocs/config', {
      method: 'POST',
      body: JSON.stringify({ action: 'validate', jsonText }),
    }),

  probeOcsQuery: async (params: {
    method: 'get' | 'post';
    title: string;
    type?: string;
    options?: string;
    token?: string;
  }): Promise<OcsQueryResponse> => {
    const headers: Record<string, string> = {};
    if (params.token) {
      headers['X-OCS-Token'] = params.token;
    }
    if (params.method === 'get') {
      const qs = buildQuery({
        title: params.title,
        type: params.type,
        options: params.options,
      });
      return request<OcsQueryResponse>(`/api/ocs/query${qs}`, { method: 'GET', headers });
    }
    return request<OcsQueryResponse>('/api/ocs/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        title: params.title,
        type: params.type ?? 'single',
        options: params.options ?? '',
      }),
    });
  },

  testTikuAdapter: (input: TikuAdapterSearchRequest, token?: string) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers['X-OCS-Token'] = token;
    }
    return request<TikuAdapterSearchResponse>(
      '/api/tiku-adapter/search?wannengDisable=1',
      {
        method: 'POST',
        headers,
        body: JSON.stringify(input),
      },
    );
  },

  buildHybridUserscriptUrl: (params?: {
    protocol?: 'http' | 'https';
    host?: string;
    port?: number;
    includeToken?: boolean;
    download?: boolean;
  }) =>
    `/api/tiku-adapter/userscript${buildQuery({
      protocol: params?.protocol,
      host: params?.host,
      port: params?.port,
      includeToken: params?.includeToken,
      download: params?.download === false ? undefined : 1,
    })}`,

  // Playground
  runPlaygroundTest: (input: Partial<PlaygroundTestInput> & { title: string }) =>
    request<PlaygroundTraceResult>('/api/playground/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  // Providers
  getProviderPresets: () => request<{ presets: ProviderPreset[] }>('/api/providers/presets'),
  getProviders: () => request<{ providers: ProviderDto[] }>('/api/providers'),
  createProvider: (
    input: Partial<ProviderCreateInput> & {
      name: string;
      kind: ProviderCreateInput['kind'];
      baseUrl: string;
    },
  ) =>
    request<{ provider: ProviderDto }>('/api/providers', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateProvider: (id: string, input: ProviderUpdateInput) =>
    request<{ provider: ProviderDto }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteProvider: (id: string) =>
    request<{ deleted: true; id: string }>(`/api/providers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  testProvider: (id: string) =>
    request<ProviderTestResult>(`/api/providers/${encodeURIComponent(id)}/test`, {
      method: 'POST',
    }),
  getProviderModels: (id: string) =>
    request<ProviderModelsResult>(`/api/providers/${encodeURIComponent(id)}/models`),
  resetProviderBreaker: (id: string) =>
    request<{ provider: ProviderDto }>(
      `/api/providers/${encodeURIComponent(id)}/reset-breaker`,
      {
        method: 'POST',
      },
    ),
  reorderProviders: (ids: string[]) =>
    request<{ providers: ProviderDto[] }>('/api/providers/reorder', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  // Question Bank
  getBank: (params?: {
    q?: string;
    type?: string;
    source?: string;
    page?: number;
    pageSize?: number;
  }) =>
    request<BankListResponse>(
      `/api/bank${buildQuery({
        q: params?.q,
        type: params?.type,
        source: params?.source,
        page: params?.page,
        pageSize: params?.pageSize,
      })}`,
    ),
  createBankItem: (input: Partial<BankCreateInput> & { question: string; answer: string }) =>
    request<{ item: BankItem }>('/api/bank', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateBankItem: (id: string, input: BankUpdateInput) =>
    request<{ item: BankItem }>(`/api/bank/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  deleteBankItem: (id: string) =>
    request<{ deleted: true; id: string }>(`/api/bank/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  importBank: (input: Partial<BankImportInput>) =>
    request<BankImportResult>('/api/bank/import', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  deduplicateBank: () =>
    request<BankDeduplicateResult>('/api/bank/deduplicate', {
      method: 'POST',
    }),
  reanswerBank: (input: Partial<BankReanswerInput>) =>
    request<BankReanswerResult>('/api/bank/reanswer', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  getBankExportUrl: (format: 'json' | 'csv') => `/api/bank/export?format=${format}`,

  // Logs
  getLogs: (params?: {
    q?: string;
    status?: string;
    hitSource?: string;
    transport?: string;
    providerId?: string;
    page?: number;
    pageSize?: number;
  }) =>
    request<QueryLogListResponse>(
      `/api/logs${buildQuery({
        q: params?.q,
        status: params?.status,
        hitSource: params?.hitSource,
        transport: params?.transport,
        providerId: params?.providerId,
        page: params?.page,
        pageSize: params?.pageSize,
      })}`,
    ),
  getLogById: (id: string) =>
    request<{ item: QueryLogItem }>(`/api/logs/${encodeURIComponent(id)}`),
  clearLogs: (olderThanDays?: number) =>
    request<{ deleted: number }>(`/api/logs${buildQuery({ olderThanDays })}`, {
      method: 'DELETE',
    }),

  // Settings & Web Search
  getSettings: () => request<{ settings: AppSettings }>('/api/settings'),
  updateSettings: (input: AppSettingsUpdateInput) =>
    request<{ settings: AppSettings }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),
  testWebSearch: (input: WebSearchTestInput) =>
    request<WebSearchTestResult>('/api/search/test', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  // Local Python + SymPy Math Sandbox
  getMathStatus: () => request<MathSandboxStatus>('/api/math/status'),
  testMathSandbox: (input?: MathTestInput) =>
    request<MathTestResult>('/api/math/test', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    }),
};
