import type { SseEvent } from '@ocs-answer/shared';

export type SseListener = (event: SseEvent) => void;

export class EventBus {
  private readonly listeners = new Set<SseListener>();
  private readonly recent: SseEvent[] = [];
  private readonly maxRecent = 50;

  subscribe(listener: SseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emit(event: SseEvent): void {
    if (event.type !== 'heartbeat') {
      this.recent.push(event);
      if (this.recent.length > this.maxRecent) {
        this.recent.shift();
      }
    }
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore broken listener
      }
    }
  }

  getRecentEvents(): SseEvent[] {
    return [...this.recent];
  }

  getSubscriberCount(): number {
    return this.listeners.size;
  }

  clear(): void {
    this.listeners.clear();
  }
}
