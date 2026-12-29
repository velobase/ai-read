export async function register() {
  if (
    process.env.NEXT_RUNTIME === 'nodejs' &&
    process.env.NEXT_PHASE !== 'phase-production-build'
  ) {
    const { startCatalogWorker } = await import('./lib/server/catalog-worker');
    startCatalogWorker();
    const { startTranslationWorker } = await import('./lib/server/translation-worker');
    startTranslationWorker();
    const { registerTracing } = await import('./lib/server/tracing');
    try {
      registerTracing();
    } catch (error) {
      const { logException } = await import('@/logger');
      logException('server.request', error, { outcome: 'error', errorKind: 'trace_configuration' });
    }
    if (process.env.DATABASE_URL) {
      const { setInstallationRecorder } = await import('@/logger');
      const { recordInstallation } = await import('./lib/server/installation-store');
      setInstallationRecorder(recordInstallation);
      const { startStoryWorker } = await import('./lib/server/story-worker');
      await startStoryWorker();
    }
  }
}

export const onRequestError: import('next').Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { logException } = await import('@/logger');
    const { clientFields } = await import('@/api-client/request-metadata');
    const [header, , validId] = clientFields.requestId;
    const clientId = request.headers[header.toLowerCase()];
    const ingressId = request.headers['x-request-id'];
    // Next's request.path can include OAuth codes and unsubscribe tokens.
    // Keep the route template, full exception and validated correlation IDs instead.
    logException('server.request', error, {
      outcome: 'error',
      errorKind: 'unhandled_request',
      method: request.method,
      context,
      clientRequestId:
        typeof clientId === 'string' && validId.test(clientId) ? clientId : undefined,
      requestId:
        typeof ingressId === 'string' &&
        (/^[a-f0-9]{32}$/i.test(ingressId) || validId.test(ingressId))
          ? ingressId
          : undefined,
    });
  }
};
