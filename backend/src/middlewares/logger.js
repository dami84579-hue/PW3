/**
 * @file logger.js
 * @description Middleware de logs estructurados, trazabilidad con X-Request-Id
 * y recolector en memoria de métricas de rendimiento (latencia P50/P95/P99, RPS y tasas de estado).
 */

const crypto = require('crypto');
const { NODE_ENV, isProduction } = require('../config/env');

// Almacén circular en memoria para métricas de rendimiento (últimas 500 peticiones)
const MAX_SAMPLES = 500;
const metricsStore = {
  startedAt: Date.now(),
  totalRequests: 0,
  statusCounts: { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 },
  methodCounts: { GET: 0, POST: 0, PUT: 0, DELETE: 0, OPTIONS: 0 },
  latenciesMs: [],
  byEndpoint: {}
};

/**
 * Calcula un percentil (ej. P50, P95, P99) sobre un arreglo numérico.
 * @param {number[]} values
 * @param {number} percentile (0 a 100)
 * @returns {number}
 */
function calculatePercentile(values, percentile) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.ceil((percentile / 100) * sorted.length) - 1;
  return Number(sorted[Math.max(0, index)].toFixed(2));
}

/**
 * Registra una muestra de tiempo de respuesta para una petición HTTP.
 */
function recordMetric(method, routeKey, statusCode, durationMs) {
  metricsStore.totalRequests += 1;
  if (metricsStore.methodCounts[method] !== undefined) {
    metricsStore.methodCounts[method] += 1;
  }

  const bucket = `${Math.floor(statusCode / 100)}xx`;
  if (metricsStore.statusCounts[bucket] !== undefined) {
    metricsStore.statusCounts[bucket] += 1;
  }

  metricsStore.latenciesMs.push(durationMs);
  if (metricsStore.latenciesMs.length > MAX_SAMPLES) {
    metricsStore.latenciesMs.shift();
  }

  if (!metricsStore.byEndpoint[routeKey]) {
    metricsStore.byEndpoint[routeKey] = { count: 0, totalMs: 0, maxMs: 0 };
  }
  const ep = metricsStore.byEndpoint[routeKey];
  ep.count += 1;
  ep.totalMs += durationMs;
  if (durationMs > ep.maxMs) ep.maxMs = Number(durationMs.toFixed(2));
}

/**
 * Obtiene el resumen consolidado de métricas de rendimiento del servidor.
 */
function getPerformanceMetrics() {
  const uptimeSeconds = Math.max(1, (Date.now() - metricsStore.startedAt) / 1000);
  const samples = metricsStore.latenciesMs;
  const avgMs = samples.length
    ? Number((samples.reduce((a, b) => a + b, 0) / samples.length).toFixed(2))
    : 0;

  const mem = process.memoryUsage();
  const endpointsSummary = {};
  for (const [key, stats] of Object.entries(metricsStore.byEndpoint)) {
    endpointsSummary[key] = {
      requests: stats.count,
      avgLatencyMs: Number((stats.totalMs / stats.count).toFixed(2)),
      maxLatencyMs: stats.maxMs
    };
  }

  const errorCount = metricsStore.statusCounts['5xx'];
  const errorRatePercent = metricsStore.totalRequests
    ? Number(((errorCount / metricsStore.totalRequests) * 100).toFixed(2))
    : 0;

  return Object.freeze({
    uptimeSeconds: Number(uptimeSeconds.toFixed(1)),
    totalRequests: metricsStore.totalRequests,
    throughputRps: Number((metricsStore.totalRequests / uptimeSeconds).toFixed(2)),
    errorRatePercent,
    latencyMs: {
      avg: avgMs,
      p50: calculatePercentile(samples, 50),
      p95: calculatePercentile(samples, 95),
      p99: calculatePercentile(samples, 99),
      samplesCount: samples.length
    },
    statusDistribution: { ...metricsStore.statusCounts },
    methodDistribution: { ...metricsStore.methodCounts },
    memoryMb: {
      rss: Number((mem.rss / 1024 / 1024).toFixed(2)),
      heapUsed: Number((mem.heapUsed / 1024 / 1024).toFixed(2)),
      heapTotal: Number((mem.heapTotal / 1024 / 1024).toFixed(2))
    },
    endpoints: endpointsSummary
  });
}

/**
 * Middleware Express para logging estructurado, cabecera X-Response-Time y captura de métricas.
 */
function requestLogger(req, res, next) {
  const startHr = process.hrtime.bigint();
  const requestId = req.headers['x-request-id'] || crypto.randomUUID();
  req.requestId = requestId;
  res.setHeader('X-Request-Id', requestId);

  // Interceptar writeHead para inyectar X-Response-Time antes de enviar cabeceras
  const originalWriteHead = res.writeHead;
  res.writeHead = function (...args) {
    const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
    if (!res.headersSent) {
      res.setHeader('X-Response-Time', `${durationMs.toFixed(2)}ms`);
    }
    return originalWriteHead.apply(this, args);
  };

  res.on('finish', () => {
    const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
    const normalizedPath = req.baseUrl
      ? `${req.baseUrl}${req.route?.path || ''}`
      : req.path.replace(/\/\d+/g, '/:id');
    const routeKey = `${req.method} ${normalizedPath}`;

    recordMetric(req.method, routeKey, res.statusCode, durationMs);

    if (NODE_ENV === 'test' && process.env.SILENT_TEST_LOGS === 'true') {
      return;
    }

    const logEntry = {
      timestamp: new Date().toISOString(),
      level: res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARN' : 'INFO',
      requestId,
      method: req.method,
      url: req.originalUrl,
      status: res.statusCode,
      latencyMs: Number(durationMs.toFixed(2)),
      ip: req.ip || req.socket?.remoteAddress || 'unknown'
    };

    if (isProduction) {
      console.log(JSON.stringify(logEntry));
    } else {
      console.log(
        `[${logEntry.timestamp}] [${logEntry.level}] ${logEntry.method} ${logEntry.url} -> ${logEntry.status} (${logEntry.latencyMs} ms)`
      );
    }
  });

  next();
}

module.exports = {
  requestLogger,
  getPerformanceMetrics,
  calculatePercentile
};
