import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { AppState } from 'react-native';
import Storage from 'expo-sqlite/kv-store';
import type PostHog from 'posthog-react-native';
import { apiOrigin } from './server-origin';

type Screen = 'library' | 'store' | 'fiction' | 'profile';
const consentKey = 'leafread:analytics-replay:v1';
const host = 'https://leaf.leafread.ai';
let client: PostHog | undefined;
let pending = Promise.resolve();

// Only the public project token is returned. Never send account headers or guest IDs.
async function connect() {
  const response = await fetch(apiOrigin + '/api/telemetry', {
    credentials: 'omit',
    redirect: 'error',
  });
  if (!response.ok)
    throw new Error(`Telemetry config ${response.status}: ${await response.text()}`);
  const config = await response.json();
  if (!config.enabled || config.host !== host || !/^phc_[a-zA-Z0-9_-]+$/.test(config.token)) return;
  const { default: PostHog } = await import('posthog-react-native');
  return new PostHog(config.token, {
    host,
    persistence: 'memory',
    personProfiles: 'never',
    captureAppLifecycleEvents: false,
    disableGeoip: true,
    disableSurveys: true,
    preloadFeatureFlags: false,
    enableSessionReplay: false,
    sessionReplayConfig: {
      maskAllTextInputs: true,
      maskAllImages: true,
      maskAllSandboxedViews: true,
      captureTouches: false,
      captureLog: false,
      captureNetworkTelemetry: false,
    },
  });
}

// Library switches remount Main. Serialize start/stop across those mounts and screen changes.
function schedule(action: () => Promise<void>) {
  pending = pending.then(action).catch((error) => console.error('LeafRead analytics', error));
}

export function useAnalytics(screen: Screen | null) {
  const [enabled, setEnabled] = useState(false);
  const [showIndicator, setShowIndicator] = useState(false);
  const [active, setActive] = useState(AppState.currentState === 'active');
  const available = !__DEV__ && apiOrigin === 'https://leafread.ai';
  useEffect(() => {
    if (!available) return;
    setEnabled(Storage.getItemSync(consentKey) === 'yes');
    const sub = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => sub.remove();
  }, [available]);

  const change = useCallback((value: boolean) => {
    Storage.setItemSync(consentKey, value ? 'yes' : 'no');
    setEnabled(value);
  }, []);

  const allowed = available && enabled && active;
  const replay = allowed && (screen === 'store' || screen === 'fiction');
  useLayoutEffect(() => {
    setShowIndicator(false);
    if (!allowed || !screen) {
      if (!enabled)
        schedule(async () => {
          await client?.optOut();
        });
      return;
    }
    let current = true;
    schedule(async () => {
      if (!current) return;
      client ??= await connect();
      if (!client || !current) return;
      await client.ready();
      if (!current) return;
      if (client.optedOut) await client.optIn();
      if (!current) return;
      await client.screen(screen);
      if (current && replay) {
        setShowIndicator(true);
        try {
          await client.startSessionRecording();
        } catch (error) {
          if (current) setShowIndicator(false);
          throw error;
        }
      }
    });
    return () => {
      current = false;
      if (replay)
        schedule(async () => {
          await client?.stopSessionRecording();
        });
    };
  }, [allowed, enabled, screen, replay]);

  return useMemo(
    () => ({ available, enabled, change, replay: replay && showIndicator }),
    [available, enabled, change, replay, showIndicator],
  );
}
