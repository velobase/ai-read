import type { AppsFlyerSDK, DeepLinkData } from '@appsflyer-sdk/js-core-plugin';
import Constants from 'expo-constants';
import { requireOptionalNativeModule } from 'expo-modules-core';
import Storage from 'expo-sqlite/kv-store';
import { AppState, Platform } from 'react-native';
import { accountSnapshot, requestScope, subscribeAccount } from './account';
import { aiIdentityHeaders } from './billing-identity';
import { apiOrigin } from './server-origin';
import { serviceFetch } from './service-fetch';

type Status = 'authorized' | 'denied' | 'restricted' | 'notDetermined' | 'notApplicable';
type Config = {
  enabled: true;
  devKey: string;
  appId: string;
  version: number;
  debug: boolean;
  attPromptTrigger: 'first_open' | 'after_first_turn';
};
type Attribution = Partial<Record<'source' | 'campaign' | 'campaignId' | 'status', string>>;

const ios = Platform.OS === 'ios';
const apple = requireOptionalNativeModule<{
  status(): Status;
  request(): Promise<Status>;
  registerInstall(): Promise<void>;
}>('LeafReadAttribution');
const enabledBuild =
  !__DEV__ &&
  Constants.expoConfig?.extra?.environment === 'production' &&
  apiOrigin === 'https://leafread.ai' &&
  (ios || Platform.OS === 'android');
const oneLink = Constants.expoConfig?.extra?.oneLink;
const endpoint = apiOrigin + '/api/mobile/v1/appsflyer';
const refreshMs = 10 * 60_000;
const boundKey = 'attribution:bound';
const turnKey = 'attribution:interacted';

// All SDK configuration and conversion results stay in process memory.
let config: Config | undefined;
let sdk: AppsFlyerSDK | undefined;
let initializedKey: string | undefined;
let stopped = false;
let started = false;
let ready = false;
let attribution: Attribution | undefined;
let previouslyBound = false;
let homeVisible = false;
let homeReady = false;
let homeTimer: ReturnType<typeof setTimeout> | undefined;
let firstTurn = false;
let lastChecked = 0;
let active = false;
let running = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let refreshing: Promise<void> | undefined;
let pending = Promise.resolve();
let lastSync = '';
let syncedAt = 0;
let navigate: ((story: string) => void) | undefined;
let deferred: string | undefined;

function status(): Status {
  return ios ? (apple?.status() ?? 'restricted') : 'notApplicable';
}

function eligible() {
  const { loading, busy, origin } = accountSnapshot();
  return !!origin && !loading && !busy;
}

function allowed() {
  return !!config && active && eligible() && (!ios || status() === 'authorized');
}

function serialize(work: () => Promise<void>) {
  pending = pending.then(work).catch((error) => {
    if (error?.name !== 'AbortError') console.error('appsflyer', error);
  });
}

function summary(data: Record<string, unknown>): Attribution {
  const clean = (value: unknown) => {
    if (typeof value !== 'string' && typeof value !== 'number') return;
    const s = String(value).trim();
    return /^[\p{L}\p{M}\p{N} _.,:+()|&-]{1,120}$/u.test(s) ? s : undefined;
  };
  return {
    source: clean(data.media_source ?? data.pid),
    campaign: clean(data.campaign ?? data.c),
    campaignId: clean(data.campaign_id ?? data.af_c_id),
    status: clean(data.af_status),
  };
}

async function bind(uid: string | null, attStatus: Status) {
  const policy = config;
  if (!eligible() || (uid && (!policy || !allowed()))) return;
  const scope = requestScope(apiOrigin, undefined, 15000);
  try {
    const account = accountSnapshot().session?.sessionId ?? 'guest';
    const body = JSON.stringify(
      uid && policy
        ? { uid, version: policy.version, attStatus, attribution }
        : { uid: null, attStatus },
    );
    const key = account + ':' + body;
    if (key === lastSync && Date.now() - syncedAt < 86_400_000) return;
    const auth = await scope.headers();
    if (status() !== attStatus || (uid && (config !== policy || !allowed()))) return;
    if (ios && uid && !previouslyBound) {
      // Remember to clear a revoked permission even if the next config fetch fails.
      previouslyBound = true;
      Storage.setItemSync(boundKey, '1');
    }
    const response = await serviceFetch(endpoint + '/device', {
      method: 'POST',
      headers: {
        ...aiIdentityHeaders(auth),
        Origin: apiOrigin,
        'Content-Type': 'application/json',
      },
      body,
      signal: scope.signal,
    });
    await scope.checkStatus(response.status);
    if (!response.ok) throw new Error('AppsFlyer device binding HTTP ' + response.status);
    const result = await response.json();
    scope.assertCurrent();
    if (result.ok === true && (!uid || result.bound)) {
      lastSync = key;
      syncedAt = Date.now();
      if (ios && !uid && previouslyBound) {
        previouslyBound = false;
        Storage.removeItemSync(boundKey);
      }
    }
  } finally {
    scope.close();
  }
}

async function syncDevice() {
  if (!allowed() || !sdk || !started || stopped) return;
  const uid = await sdk.getAppsFlyerUID();
  if (uid && allowed()) await bind(uid, status());
}

// Only a host signed into the native build can enable OneLink navigation.
// Never accept an arbitrary destination URL or private save ID from a link.
async function openCampaign(link: DeepLinkData) {
  if (!oneLink || !allowed() || link.status !== 'FOUND') return;
  const code = link.deepLink?.deep_link_value;
  if (typeof code !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(code)) return;
  const response = await serviceFetch(endpoint + '/link?campaign=' + encodeURIComponent(code), {
    method: 'GET',
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error('Campaign resolution HTTP ' + response.status);
  const data = await response.json();
  if (!allowed() || typeof data.story !== 'string') return;
  if (navigate) navigate(data.story);
  else deferred = data.story;
}

export function onCampaignStory(open: (story: string) => void) {
  navigate = open;
  if (deferred && allowed()) {
    const story = deferred;
    deferred = undefined;
    open(story);
  }
  return () => {
    if (navigate === open) navigate = undefined;
  };
}

async function startSession() {
  if (!sdk || stopped || !ready || !allowed()) return;
  ready = false;
  await sdk.start();
  started = true;
  await syncDevice();
}

async function stop() {
  attribution = undefined;
  deferred = undefined;
  if (!sdk || stopped) return;
  lastSync = '';
  await sdk.stop({ shouldStop: true });
  stopped = true;
  started = false;
}

async function activate(policy: Config) {
  // SDK 7 initializes once per native process. A changed key stops the old
  // instance immediately and takes effect on the next cold start.
  if (initializedKey && initializedKey !== policy.devKey) return stop();
  if (!sdk) {
    const af: AppsFlyerSDK = require('react-native-appsflyer').AppsFlyer;
    const links = {
      onDeepLinking: (link: DeepLinkData) => {
        void openCampaign(link).catch((error) => console.error('appsflyer.link', error));
      },
    };
    if (oneLink && !ios) await af.registerDeepLinkListener(links);
    await af.enableDebug({ enabled: policy.debug });
    if (config !== policy || !allowed()) return;
    // Register immediately after calling init so the first native ready event is not lost.
    const init = af.init({ devKey: policy.devKey, ...(ios ? { appId: policy.appId } : {}) });
    const readyListener = af.registerSessionReadyListener(() => {
      ready = true;
      serialize(startSession);
    });
    const conversion = af.registerConversionListener({
      onConversionDataSuccess: (data) => {
        if (!config || stopped || (ios && status() !== 'authorized')) return;
        attribution = summary(data);
        serialize(syncDevice);
      },
      onConversionDataFail: (error) => console.error('appsflyer.conversion', error),
    });
    await Promise.all([init, readyListener, conversion]);
    sdk = af;
    initializedKey = policy.devKey;
    if (oneLink && ios) await af.registerDeepLinkListener(links);
    if (config !== policy || (ios && status() !== 'authorized')) return stop();
    if (await af.isStopped()) stopped = true;
  } else {
    await sdk.enableDebug({ enabled: policy.debug });
  }
  if (stopped && allowed()) {
    await sdk.stop({ shouldStop: false });
    stopped = false;
    ready = await sdk.isSessionReady();
  }
  if (ready) await startSession();
  else await syncDevice();
}

async function reconcile() {
  const policy = config;
  if (!policy) {
    await stop();
    if (active && ios && previouslyBound && status() !== 'authorized') await bind(null, status());
    return;
  }
  if (!active) return;
  if (!eligible()) {
    if (ios && status() !== 'authorized') await stop();
    return;
  }
  if (ios) {
    if (!apple) throw new Error('Missing iOS attribution bridge');
    const due = policy.attPromptTrigger === 'first_open' ? homeReady : firstTurn;
    let permission = status();
    // SDK 7 requires the system prompt before init. Don't block the Home timer
    // with a network write while waiting for the first frame.
    if (
      permission === 'notDetermined' &&
      !due &&
      !previouslyBound &&
      policy.attPromptTrigger === 'first_open'
    ) {
      void apple.registerInstall().catch((error) => console.error('appsflyer.skan', error));
      return;
    }
    if (permission === 'notDetermined' && due) permission = await apple.request();
    if (config !== policy || !running) return;
    if (permission !== 'authorized') {
      void apple.registerInstall().catch((error) => console.error('appsflyer.skan', error));
      await Promise.all([stop(), bind(null, permission)]);
      return;
    }
  }
  if (allowed()) await activate(policy);
}

function schedule() {
  clearTimeout(timer);
  if (running && active) {
    timer = setTimeout(refresh, Math.max(0, lastChecked + refreshMs - Date.now()));
  }
}

function refresh() {
  if (!running || !active || refreshing) return;
  refreshing = (async () => {
    const response = await serviceFetch(endpoint, {
      method: 'GET',
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error('AppsFlyer configuration HTTP ' + response.status);
    const data = await response.json();
    if (
      data.enabled === true &&
      typeof data.devKey === 'string' &&
      data.devKey &&
      typeof data.appId === 'string' &&
      data.appId &&
      Number.isInteger(data.version) &&
      typeof data.debug === 'boolean' &&
      ['first_open', 'after_first_turn'].includes(data.attPromptTrigger)
    )
      config = data;
    else config = undefined;
  })()
    .catch((error) => {
      config = undefined;
      console.error('appsflyer.config', error);
    })
    .finally(() => {
      refreshing = undefined;
      lastChecked = Date.now();
      serialize(reconcile);
      schedule();
    });
}

export function attributionHomeMounted() {
  if (Date.now() - lastChecked > 5000) refresh();
}

function scheduleHomePrompt() {
  clearTimeout(homeTimer);
  if (!active) homeReady = false;
  if (!running || !active || !homeVisible || homeReady || !ios) return;
  homeTimer = setTimeout(() => {
    homeReady = true;
    if (config?.attPromptTrigger === 'first_open') serialize(reconcile);
  }, 1500);
}

// Start the clock at the first visible shelf layout, never on the loading spinner.
export function attributionHomeVisible() {
  homeVisible = true;
  scheduleHomePrompt();
  return () => {
    homeVisible = homeReady = false;
    clearTimeout(homeTimer);
  };
}

// This is solely an ATT timing signal. Conversions are recorded by the server.
export function completedStoryTurn() {
  if (!enabledBuild || !ios || firstTurn) return;
  firstTurn = true;
  void Storage.setItem(turnKey, '1').catch((error) => console.error('appsflyer.turn', error));
  if (config?.attPromptTrigger === 'after_first_turn') serialize(reconcile);
}

export function startAttribution() {
  if (!enabledBuild) return;
  running = true;
  active = AppState.currentState === 'active';
  if (ios) {
    try {
      previouslyBound = !!Storage.getItemSync(boundKey);
      firstTurn = !!Storage.getItemSync(turnKey);
    } catch (error) {
      console.error('appsflyer.launch', error);
    }
  }
  scheduleHomePrompt();
  refresh();
  const account = subscribeAccount(() => {
    if ((config || previouslyBound) && !refreshing) serialize(reconcile);
  });
  const state = AppState.addEventListener('change', (next) => {
    active = next === 'active';
    clearTimeout(timer);
    scheduleHomePrompt();
    if (!active) return;
    // Re-check local ATT on every resume, even if the remote policy is fresh.
    if ((config || previouslyBound) && ios && status() !== 'authorized') serialize(reconcile);
    if (Date.now() - lastChecked >= refreshMs) refresh();
    else {
      schedule();
      if (!ios || status() === 'authorized') serialize(reconcile);
    }
  });
  return () => {
    running = active = false;
    clearTimeout(timer);
    clearTimeout(homeTimer);
    account();
    state.remove();
  };
}
