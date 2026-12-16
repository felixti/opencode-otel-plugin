import { BasicTracerProvider, BatchSpanProcessor } from "@opentelemetry/sdk-trace-base"
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics"
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto"
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto"
import type { Resource } from "@opentelemetry/resources"

export interface Providers {
  tracerProvider: BasicTracerProvider
  meterProvider: MeterProvider
  tracer: import("@opentelemetry/api").Tracer
  meter: import("@opentelemetry/api").Meter
}

export function initProviders(resource: Resource, tracerName: string, meterName: string): Providers {
  const traceExporter = new OTLPTraceExporter()
  const tracerProvider = new BasicTracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor(traceExporter, {
        maxQueueSize: 128,
        maxExportBatchSize: 32,
        scheduledDelayMillis: 15_000,
        exportTimeoutMillis: 10_000,
      }),
    ],
  })

  const metricExporter = new OTLPMetricExporter()
  const metricReader = new PeriodicExportingMetricReader({
    exporter: metricExporter,
    exportIntervalMillis: 60_000,
    exportTimeoutMillis: 10_000,
  })
  const meterProvider = new MeterProvider({ resource, readers: [metricReader] })

  return {
    tracerProvider,
    meterProvider,
    tracer: tracerProvider.getTracer(tracerName),
    meter: meterProvider.getMeter(meterName),
  }
}
