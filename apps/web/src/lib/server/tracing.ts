import 'server-only';
import { registerTelemetry } from 'ai';
import { OpenTelemetry } from '@ai-sdk/otel';
import { context } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import {
  TracerProvider,
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
} from '@opentelemetry/sdk-trace';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { logException, setTelemetryTracer } from '@/logger';

const shared = globalThis as typeof globalThis & { bypageTracer?: TracerProvider };

export function registerTracing() {
  // No exporter is constructed without an explicit collector address.
  if (shared.bypageTracer || !process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return;
  const endpoint = new URL(process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password)
    throw new Error('Invalid trace collector configuration.');
  const configured = Number(process.env.OTEL_TRACES_SAMPLE_RATIO ?? '0.1');
  const ratio = Number.isFinite(configured) ? Math.min(1, Math.max(0, configured)) : 0.1;
  const exporter = new OTLPTraceExporter({ url: endpoint.href, timeoutMillis: 5000 });
  const provider = new TracerProvider({
    resource: resourceFromAttributes({
      'service.name': process.env.OTEL_SERVICE_NAME || 'leafread',
      'service.namespace': 'leafread',
      ...(process.env.OTEL_SERVICE_VERSION
        ? { 'service.version': process.env.OTEL_SERVICE_VERSION }
        : {}),
      'deployment.environment.name':
        process.env.OTEL_DEPLOYMENT_ENVIRONMENT || process.env.NODE_ENV,
    }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: {
          export(spans, done) {
            exporter.export(spans, (result) => {
              try {
                if (result.error)
                  logException('tracing.export', result.error, { spanCount: spans.length });
              } finally {
                done(result);
              }
            });
          },
          forceFlush: () => exporter.forceFlush(),
          shutdown: () => exporter.shutdown(),
        },
        maxQueueSize: 512,
        maxExportBatchSize: 64,
        scheduledDelayMillis: 5000,
      }),
    ],
  });
  shared.bypageTracer = provider;
  // Intentionally private provider: automatic HTTP/SQL instrumentation could capture
  // book IDs, callback URLs, credentials or query text. Only our allowlisted spans export.
  const manager = new AsyncLocalStorageContextManager().enable();
  if (!context.setGlobalContextManager(manager)) manager.disable();
  const tracer = provider.getTracer('leafread');
  setTelemetryTracer(tracer);
  registerTelemetry(new OpenTelemetry({ tracer, headers: false }));
  process.once('SIGTERM', () => {
    void provider.shutdown().catch((error) => logException('tracing.shutdown', error));
  });
}
