import type { ServerConfig } from './config.js';
import type { AppDatabase } from './db/database.js';
import type { BankRepository } from './db/repositories/bank-repo.js';
import type { LogRepository } from './db/repositories/log-repo.js';
import type { ProviderRepository } from './db/repositories/provider-repo.js';
import type { SettingsRepository } from './db/repositories/settings-repo.js';
import type { AnsweringOrchestrator } from './engine/orchestrator.js';
import type { EventBus } from './events/bus.js';
import type { WebSearchService } from './search/web-search.js';
import type { SecretVault } from './security/crypto.js';
import type { DnsLookupFn, ImageFetchFn } from './tiku/image-fetcher.js';

export interface ServerContext {
  version: string;
  startedAt: number;
  config: ServerConfig;
  appDb: AppDatabase;
  vault: SecretVault;
  providers: ProviderRepository;
  bank: BankRepository;
  logs: LogRepository;
  settings: SettingsRepository;
  eventBus: EventBus;
  webSearch: WebSearchService;
  orchestrator: AnsweringOrchestrator;
  imageFetch?: ImageFetchFn;
  dnsLookup?: DnsLookupFn;
}
