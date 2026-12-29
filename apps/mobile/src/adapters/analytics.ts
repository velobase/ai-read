import Constants from 'expo-constants';
import { channel } from 'expo-updates';
import PostHog from 'posthog-react-native';
import { apiOrigin } from './server-origin';

function previewAnalytics() {
  const token = Constants.expoConfig?.extra?.previewPostHogKey;
  if (
    __DEV__ ||
    channel !== 'preview' ||
    apiOrigin !== 'https://leafread.ai' ||
    typeof token !== 'string' ||
    !token.startsWith('phc_')
  )
    return null;

  return new PostHog(token, {
    host: 'https://leaf.leafread.ai',
    captureAppLifecycleEvents: true,
    disableSurveys: true,
    personProfiles: 'never',
    errorTracking: { autocapture: false },
    flushAt: 10,
    flushInterval: 3500,
    enableSessionReplay: true,
    sessionReplayConfig: {
      // The native SDK ORs local and remote masks. Let the project decide both.
      maskAllTextInputs: false,
      maskAllImages: false,
      captureLog: false,
      captureNetworkTelemetry: false,
      captureTouches: false,
    },
  });
}

export const analytics = previewAnalytics();

export function trackScreen(name: string) {
  void analytics?.screen(name).catch((error) => console.error('[PostHog] screen', error));
}
