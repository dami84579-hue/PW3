/**
 * @file app.js
 * @description Configuración de la aplicación Express para desarrollo y producción:
 * - Cabeceras de seguridad HTTPS (HSTS, X-Content-Type-Options, X-Frame-Options)
 * - CORS controlado por lista blanca de variables de entorno (CORS_ORIGINS)
 * - Logs estructurados y recolector de métricas de rendimiento (/api/metrics)
 * - Health Check integral (/health y /api/health) sin exponer secretos
 */

const express = require('express');
const path = require('path');
const fs = require('fs');
const session = require('express-session');
const MemoryStore = require('memorystore')(session);
const env = require('./config/env');
const { checkDatabaseHealth } = require('./config/database');
const { requestLogger, getPerformanceMetrics } = require('./middlewares/logger');
const itemsRoutes = require('./routes/items.routes');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');

const app = express();

// Confiar en el proxy inverso de la plataforma cloud (Render, Railway, Vercel) para HTTPS y cookies seguras
app.set('trust proxy', 1);
app.disable('x-powered-by');

// 1. Middleware de Seguridad y Redirección HTTPS en Producción
app.use((req, res, next) => {
  // Forzar HTTPS detrás de balanceador cloud cuando ENFORCE_HTTPS está habilitado
  const proto = req.headers['x-forwarded-proto'];
  if (env.isProduction && env.ENFORCE_HTTPS && proto && proto !== 'https') {
    // 308 conserva el método y el cuerpo (301 haría que POST/PUT se reenvíen como GET)
    return res.redirect(308, `https://${req.headers.host}${req.originalUrl}`);
  }

  // Cabeceras de seguridad recomendadas (OWASP)
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// 2. Configuración de CORS controlada por variables de entorno (CORS_ORIGINS)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  const allowAll = env.CORS_ORIGINS.includes('*');

  if (!origin) {
    // Peticiones same-origin, curl o health checks de plataforma
    res.header('Access-Control-Allow-Origin', '*');
  } else if (allowAll || !env.isProduction || env.CORS_ORIGINS.includes(origin)) {
    res.header('Access-Control-Allow-Origin', origin);
    res.header('Vary', 'Origin');
  }

  res.header('Access-Control-Allow-Credentials', 'true');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header(
    'Access-Control-Allow-Headers',
    'Origin, X-Requested-With, Content-Type, Accept, Authorization, If-None-Match, X-Request-Id'
  );
  res.header('Access-Control-Expose-Headers', 'ETag, X-Response-Time, X-Request-Id, Content-Disposition');

  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// 3. Middleware de Logs Estructurados y Medición de Latencia (X-Response-Time)
app.use(requestLogger);

// 4. Parseo de JSON y payloads URL-encoded con límite de seguridad
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));

// 5. Configuración de sesiones con secreto desde variable de entorno (sin secretos hardcodeados)
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 24; // 24 horas de vigencia
app.use(session({
  name: 'inventario.sid',
  secret: env.SESSION_SECRET,
  // Almacén en memoria que elimina periódicamente las sesiones expiradas
  // (el MemoryStore por defecto de express-session nunca las libera).
  store: new MemoryStore({ checkPeriod: SESSION_MAX_AGE_MS }),
  resave: false,
  // Solo se crea sesión cuando se registra una acción: health checks y visitas anónimas no ocupan memoria.
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? 'none' : 'lax',
    maxAge: SESSION_MAX_AGE_MS
  }
}));

// 6. Endpoints de Observabilidad: Health Check (/health y /api/health) y Métricas (/api/metrics)
const healthHandler = async (req, res) => {
  const dbHealth = await checkDatabaseHealth();
  const io = req.app.get('io');
  const activeSockets = io ? io.engine?.clientsCount || 0 : 0;
  const isHealthy = dbHealth.status === 'UP';

  const payload = Object.freeze({
    estado: isHealthy ? 'saludable' : 'degradado',
    status: isHealthy ? 'UP' : 'DOWN',
    timestamp: new Date().toISOString(),
    environment: env.NODE_ENV,
    uptimeSeconds: Number(process.uptime().toFixed(1)),
    httpsEnforced: env.ENFORCE_HTTPS,
    corsAllowedOrigins: env.CORS_ORIGINS,
    database: dbHealth,
    websocket: {
      status: io ? 'READY' : 'DISABLED',
      connectedClients: activeSockets
    }
  });

  return res.status(isHealthy ? 200 : 503).json(payload);
};

app.get('/health', healthHandler);
app.get('/api/health', healthHandler);

app.get('/api/metrics', async (req, res) => {
  const dbHealth = await checkDatabaseHealth();
  const metrics = getPerformanceMetrics();
  return res.status(200).json(Object.freeze({
    estado: 'éxito',
    status: 'success',
    timestamp: new Date().toISOString(),
    databaseLatencyMs: dbHealth.latencyMs,
    metrics
  }));
});

// 7. Enrutador principal de la API REST
app.use('/api/items', itemsRoutes);

// 8. Servir estáticos: si existe build de producción del frontend (frontend/dist) y SERVE_FRONTEND=true, o monitor Socket.io
const frontendDistPath = path.resolve(__dirname, '../../frontend/dist');
if (process.env.SERVE_FRONTEND === 'true' && fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));
} else {
  app.use(express.static(path.join(__dirname, 'public')));
}

// 9. Manejador de rutas no encontradas (404) y gestor global de errores
app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
