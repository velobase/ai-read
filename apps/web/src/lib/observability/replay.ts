// Only the public parts of HomePage opt into replay. The server sends analytics separately.
let recorder: typeof import('posthog-js/full/no-external').default | undefined;
let consent = false;
let generation = 0;

function publicPage() {
  return (
    location.origin === 'https://leafread.ai' &&
    (location.pathname === '/' || location.pathname === '/discover') &&
    !location.search &&
    !location.hash
  );
}

function publicUrl() {
  return location.origin + (location.pathname === '/discover' ? '/discover' : '/');
}

export function updateReplay(token: string | null | undefined, homeMounted: boolean) {
  const current = ++generation;
  const revoked = consent && !token;
  consent = Boolean(token);
  if (!token || !homeMounted || !publicPage()) {
    recorder?.stopSessionRecording();
    if (revoked) recorder?.reset();
    return;
  }
  if (recorder) {
    recorder.startSessionRecording();
    return;
  }
  // Load the bundled recorder only after explicit consent, without injecting third-party scripts.
  void import('posthog-js/full/no-external')
    .then(({ default: posthog }) => {
      if (current !== generation || !publicPage()) return;
      posthog.init(token, {
        api_host: 'https://leaf.leafread.ai',
        persistence: 'memory',
        person_profiles: 'never',
        respect_dnt: true,
        ip: false,
        save_referrer: false,
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_exceptions: false,
        capture_heatmaps: false,
        capture_dead_clicks: false,
        capture_performance: { network_timing: false, web_vitals: false },
        enable_recording_console_log: false,
        disable_surveys: true,
        disable_product_tours: true,
        disable_conversations: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        advanced_disable_feature_flags: true,
        advanced_disable_feature_flags_on_first_load: true,
        disable_capture_url_hashes: true,
        disable_beacon: true,
        __preview_disable_xhr_credentials: true,
        request_batching: false,
        get_current_url: publicUrl,
        before_send: (event) => (consent && event?.event === '$snapshot' ? event : null),
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: '*',
          maskAttributeFn: (name, value) => (name === 'class' ? value : ''),
          blockSelector:
            'body > :not([data-replay-home]), .ph-no-capture, script, meta, [hidden], [role="dialog"], form, input, textarea, select, [contenteditable], img, canvas, video, iframe',
          recordHeaders: false,
          recordBody: false,
          captureCanvas: { recordCanvas: false },
          captureJsonLd: false,
          // The SDK passes a single name for replay page URLs. Discard network entries entirely.
          maskCapturedNetworkRequestFn: (entry) =>
            Object.keys(entry).length === 1 ? { ...entry, name: publicUrl() } : null,
        },
      });
      recorder = posthog;
    })
    .catch((error) => console.error('PostHog replay could not start', error));
}
