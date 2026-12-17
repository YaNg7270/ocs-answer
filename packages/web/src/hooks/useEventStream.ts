import { useEffect, useRef, useState } from 'react';
import type { SseEvent } from '@ocs-answer/shared';

const EVENT_TYPES: SseEvent['type'][] = [
  'query:start',
  'query:complete',
  'provider:updated',
  'bank:updated',
  'settings:updated',
  'heartbeat',
];

export function useEventStream(onEvent: (event: SseEvent) => void): {
  connected: boolean;
} {
  const [connected, setConnected] = useState(false);
  const handlerRef = useRef(onEvent);
  handlerRef.current = onEvent;

  useEffect(() => {
    let es: EventSource | null = null;
    let disposed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      if (disposed) return;
      es = new EventSource('/api/events?replay=true');

      es.onopen = () => {
        if (!disposed) setConnected(true);
      };

      es.onerror = () => {
        if (disposed) return;
        setConnected(false);
        es?.close();
        es = null;
        if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
        reconnectTimer = window.setTimeout(connect, 2500);
      };

      for (const eventType of EVENT_TYPES) {
        es.addEventListener(eventType, (evt) => {
          const msg = evt as MessageEvent<string>;
          try {
            const parsed = JSON.parse(msg.data) as SseEvent;
            if (!disposed) {
              setConnected(true);
              handlerRef.current(parsed);
            }
          } catch {
            // Ignore malformed SSE payload
          }
        });
      }
    };

    connect();

    return () => {
      disposed = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      es?.close();
    };
  }, []);

  return { connected };
}
