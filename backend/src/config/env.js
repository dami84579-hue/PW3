/**
 * @file env.js
 * @description Cargador centralizado de variables de entorno sin dependencias externas.
 * Lee archivos .env locales (si existen) y expone configuración validada sin exponer secretos.
 */

const fs = require('fs');
const path = require('path');

// Cargar archivo .env local si existe (en producción las variables se inyectan desde el panel del proveedor cloud)
const envPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(envPath)) {
  const content = fs.readFileSync(envPath, 'utf-8');
  content.split(/\r?\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) return;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  });
}

const NODE_ENV = process.env.NODE_ENV || 'development';
const isProduction = NODE_ENV === 'production';

// Puerto dinámico asignado por la plataforma en la nube (Render, Railway, Fly.io)
const PORT = Number(process.env.PORT) || 3000;

// Cadena de conexión a base de datos (soporta DATABASE_URL o ruta SQLite local como fallback)
const DATABASE_URL = process.env.DATABASE_URL || 'sqlite://./inventario.db';
const DB_PATH = process.env.DB_PATH || (
  DATABASE_URL.startsWith('sqlite://')
    ? path.resolve(__dirname, '../../', DATABASE_URL.replace('sqlite://', ''))
    : path.resolve(__dirname, '../../inventario.db')
);

// SSL para PostgreSQL: DATABASE_SSL=true|false explícito; por defecto activo salvo en localhost
// o cuando la URL indica sslmode=disable (p. ej. URL interna de Render).
const DATABASE_SSL = process.env.DATABASE_SSL !== undefined
  ? process.env.DATABASE_SSL === 'true'
  : !/localhost|127\.0\.0\.1|sslmode=disable/i.test(DATABASE_URL);

// Lista blanca de orígenes CORS permitidos
const rawOrigins = process.env.CORS_ORIGINS || 'https://pw-3-weld.vercel.app,http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000';
const CORS_ORIGINS = rawOrigins
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

// Secreto de sesión inyectado por variable de entorno.
// En producción es obligatorio: un valor por defecto escrito en el código permitiría falsificar cookies.
if (isProduction && !process.env.SESSION_SECRET) {
  throw new Error('[SECURITY] SESSION_SECRET no está definido en producción. Configure la variable de entorno antes de iniciar.');
}
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-local-fallback-secret-no-usar-en-prod';

const ENFORCE_HTTPS = process.env.ENFORCE_HTTPS === 'true' || isProduction;
const LOG_LEVEL = process.env.LOG_LEVEL || (isProduction ? 'info' : 'debug');

/**
 * Enmascara credenciales y secretos dentro de una cadena de conexión para logs y health check.
 * Ejemplo: postgres://user:supersecret@host.neon.tech/db -> postgres://user:****@host.neon.tech/db
 * @param {string} urlStr
 * @returns {string}
 */
function maskConnectionString(urlStr = DATABASE_URL) {
  if (!urlStr) return 'no-configured';
  if (urlStr.startsWith('sqlite://')) return urlStr;
  try {
    const parsed = new URL(urlStr);
    if (parsed.password) {
      parsed.password = '****';
    }
    if (parsed.searchParams.has('authToken')) {
      parsed.searchParams.set('authToken', '****');
    }
    if (parsed.searchParams.has('apiKey')) {
      parsed.searchParams.set('apiKey', '****');
    }
    return parsed.toString();
  } catch {
    return urlStr.replace(/:([^:@/]+)@/, ':****@');
  }
}

module.exports = Object.freeze({
  NODE_ENV,
  isProduction,
  PORT,
  DATABASE_URL,
  DB_PATH,
  DATABASE_SSL,
  CORS_ORIGINS,
  SESSION_SECRET,
  ENFORCE_HTTPS,
  LOG_LEVEL,
  maskConnectionString
});
