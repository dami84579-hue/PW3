/**
 * @file benchmark_performance.js
 * @description Suite automatizada de pruebas de rendimiento, health check y optimización.
 * Evalúa al menos dos métricas cuantitativas clave exigidas por la actividad:
 *  1. Latencia de Respuesta HTTP (Promedio, Mediana P50, Percentil P95, P99) y Throughput (RPS)
 *     bajo carga concurrente de lectura + efectividad de caché ETag (304 Not Modified).
 *  2. Rendimiento Transaccional CRUD y Búsqueda Indexada en SQLite3 (WAL + Índices B-Tree),
 *     validando 0% de tasa de error y verificando los endpoints /health y /api/metrics.
 */

process.env.NODE_ENV = 'test';
process.env.SILENT_TEST_LOGS = 'true';

const http = require('http');
const assert = require('assert');
const app = require('../src/app');
const { calculatePercentile } = require('../src/middlewares/logger');

const BENCH_PORT = 4590;
const server = http.createServer(app);

function httpRequest(method, path, body = null, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const startHr = process.hrtime.bigint();
    const headers = {
      'Content-Type': 'application/json',
      ...customHeaders
    };

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: BENCH_PORT,
        path,
        method,
        headers
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          const durationMs = Number(process.hrtime.bigint() - startHr) / 1e6;
          let parsed = raw;
          try {
            parsed = raw ? JSON.parse(raw) : null;
          } catch {
            parsed = raw;
          }
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: parsed,
            durationMs,
            bytes: Buffer.byteLength(raw || '', 'utf-8')
          });
        });
      }
    );

    req.on('error', reject);
    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

server.listen(BENCH_PORT, '127.0.0.1', async () => {
  console.log('===================================================================');
  console.log('🚀 INICIANDO SUITE DE PRUEBAS DE RENDIMIENTO Y OBSERVABILIDAD');
  console.log('===================================================================\n');

  try {
    // ------------------------------------------------------------------------
    // 0. Verificación de Health Check y Cabeceras de Seguridad
    // ------------------------------------------------------------------------
    console.log('0. Verificando Health Check (/health) y Cabeceras de Seguridad OWASP...');
    const healthRes = await httpRequest('GET', '/health');
    assert.strictEqual(healthRes.status, 200, 'El endpoint /health debe responder 200 OK');
    assert.strictEqual(healthRes.body.status, 'UP', 'El estado general debe ser UP');
    assert.strictEqual(healthRes.body.database.status, 'UP', 'La base de datos debe estar UP');
    assert(healthRes.headers['strict-transport-security'], 'Debe incluir cabecera HSTS (HTTPS)');
    assert.strictEqual(healthRes.headers['x-content-type-options'], 'nosniff');
    assert(healthRes.headers['x-response-time'], 'Debe incluir métrica X-Response-Time');
    assert(!JSON.stringify(healthRes.body).includes('SESSION_SECRET'), 'No debe exponer secretos');
    console.log(`   ✓ Health Check UP | DB Latency: ${healthRes.body.database.latencyMs} ms | X-Response-Time: ${healthRes.headers['x-response-time']}\n`);

    // ------------------------------------------------------------------------
    // PRUEBA DE RENDIMIENTO 1: Carga Concurrente (100 req) + Optimización ETag
    // ------------------------------------------------------------------------
    const CONCURRENCY_REQUESTS = 100;
    console.log(`1. Ejecutando Prueba de Rendimiento #1: ${CONCURRENCY_REQUESTS} lecturas concurrentes (GET /api/items)...`);

    const batchStart = process.hrtime.bigint();
    const responses = await Promise.all(
      Array.from({ length: CONCURRENCY_REQUESTS }, () => httpRequest('GET', '/api/items'))
    );
    const totalBatchSeconds = (Number(process.hrtime.bigint() - batchStart) / 1e9) || 0.001;

    const latencies = responses.map((r) => r.durationMs);
    const all200 = responses.every((r) => r.status === 200);
    assert.strictEqual(all200, true, 'Todas las peticiones concurrentes deben responder 200 OK');

    const avgLatency = Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2));
    const p50Latency = calculatePercentile(latencies, 50);
    const p95Latency = calculatePercentile(latencies, 95);
    const p99Latency = calculatePercentile(latencies, 99);
    const throughputRps = Number((CONCURRENCY_REQUESTS / totalBatchSeconds).toFixed(2));

    // Comparación con caché condicional ETag (304 Not Modified)
    const sampleEtag = responses[0].headers['etag'];
    assert(sampleEtag, 'La respuesta GET /api/items debe emitir cabecera ETag');
    const cachedRes = await httpRequest('GET', '/api/items', null, { 'If-None-Match': sampleEtag });
    assert.strictEqual(cachedRes.status, 304, 'Petición con ETag vigente debe responder 304 Not Modified');

    console.log(`   ✓ Tasa de éxito         : 100% (${CONCURRENCY_REQUESTS}/${CONCURRENCY_REQUESTS} respuestas 200 OK)`);
    console.log(`   ✓ Latencia Promedio     : ${avgLatency} ms`);
    console.log(`   ✓ Latencia Mediana (P50): ${p50Latency} ms`);
    console.log(`   ✓ Latencia P95 / P99    : P95 = ${p95Latency} ms | P99 = ${p99Latency} ms (Umbral SLA < 250 ms)`);
    console.log(`   ✓ Throughput alcanzado  : ${throughputRps} req/seg`);
    console.log(`   ✓ Optimización ETag 304 : Payload reducido de ${responses[0].bytes} bytes a ${cachedRes.bytes} bytes (ahorro 100% body)\n`);

    assert(p95Latency < 250, `El percentil P95 (${p95Latency} ms) debe ser menor a 250 ms`);

    // ------------------------------------------------------------------------
    // PRUEBA DE RENDIMIENTO 2: Estrés Transaccional CRUD y Búsqueda Indexada SQL
    // ------------------------------------------------------------------------
    const CRUD_ITERATIONS = 25;
    console.log(`2. Ejecutando Prueba de Rendimiento #2: ${CRUD_ITERATIONS} ciclos completos CRUD + Búsqueda Indexada (?q=)...`);

    const writeLatencies = [];
    const searchLatencies = [];
    const createdIds = [];

    for (let i = 0; i < CRUD_ITERATIONS; i++) {
      const sku = `BENCH-${Date.now()}-${i}`;
      const createRes = await httpRequest('POST', '/api/items', {
        sku,
        nombre: `Producto Benchmark Rendimiento ${i}`,
        stock: 10 + i,
        precio: 99.95
      });
      assert.strictEqual(createRes.status, 201);
      writeLatencies.push(createRes.durationMs);
      createdIds.push(createRes.body.data.id);

      // Búsqueda indexada por SKU/Nombre
      const searchRes = await httpRequest('GET', `/api/items?q=${encodeURIComponent(sku)}`);
      assert.strictEqual(searchRes.status, 200);
      assert.strictEqual(searchRes.body.count, 1);
      searchLatencies.push(searchRes.durationMs);
    }

    // Limpieza transaccional de los registros de prueba
    for (const id of createdIds) {
      const delRes = await httpRequest('DELETE', `/api/items/${id}`);
      assert.strictEqual(delRes.status, 200);
    }

    const avgWriteMs = Number((writeLatencies.reduce((a, b) => a + b, 0) / writeLatencies.length).toFixed(2));
    const p95WriteMs = calculatePercentile(writeLatencies, 95);
    const avgSearchMs = Number((searchLatencies.reduce((a, b) => a + b, 0) / searchLatencies.length).toFixed(2));
    const p95SearchMs = calculatePercentile(searchLatencies, 95);

    console.log(`   ✓ Escritura SQL (POST)  : Promedio = ${avgWriteMs} ms | P95 = ${p95WriteMs} ms`);
    console.log(`   ✓ Búsqueda Indexada (?q): Promedio = ${avgSearchMs} ms | P95 = ${p95SearchMs} ms`);
    console.log(`   ✓ Limpieza (DELETE)     : ${createdIds.length} registros temporales eliminados sin residuos\n`);

    // ------------------------------------------------------------------------
    // 3. Verificación del Endpoint de Métricas (/api/metrics)
    // ------------------------------------------------------------------------
    console.log('3. Consultando telemetría consolidada en GET /api/metrics...');
    const metricsRes = await httpRequest('GET', '/api/metrics');
    assert.strictEqual(metricsRes.status, 200);
    const m = metricsRes.body.metrics;
    console.log(`   ✓ Total Peticiones Medibles : ${m.totalRequests}`);
    console.log(`   ✓ Tasa de Error Global (5xx): ${m.errorRatePercent}%`);
    console.log(`   ✓ Uso de Memoria (Heap/RSS) : Heap = ${m.memoryMb.heapUsed} MB | RSS = ${m.memoryMb.rss} MB`);

    console.log('\n===================================================================');
    console.log('🎉 BENCHMARK Y PRUEBAS DE RENDIMIENTO SUPERADAS EXITOSAMENTE 🎉');
    console.log('===================================================================');

    server.close(() => process.exit(0));
  } catch (err) {
    console.error('❌ Falló la suite de rendimiento:', err);
    server.close(() => process.exit(1));
  }
});
