/**
 * @file errorHandler.js
 * @description Middlewares para manejo uniforme de errores y rutas no encontradas.
 * Garantiza el cumplimiento del contrato JSON estricto en español:
 * { "status": "error", "code": <statusCode>, "message": "<mensaje>", "details": [], "timestamp": "<ISO_DATE>" }
 */

/**
 * Clase para errores operacionales con código HTTP y detalles estructurados.
 */
class AppError extends Error {
  constructor(message, statusCode = 500, details = []) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.details = Array.isArray(details) ? details : [details];
    Error.captureStackTrace(this, this.constructor);
  }
}

/**
 * Middleware para capturar rutas inexistentes (404).
 */
const notFoundHandler = (req, res, next) => {
  const error = new AppError(`Ruta no encontrada: ${req.method} ${req.originalUrl}`, 404);
  next(error);
};

/**
 * Middleware global de manejo de errores.
 */
const errorHandler = (err, req, res, next) => {
  // Detectar errores de restricción UNIQUE o CHECK en SQLite3 y PostgreSQL (23505 / 23514)
  const isUniqueConstraint =
    err.code === '23505' ||
    (typeof err.message === 'string' && (
      err.message.includes('UNIQUE constraint failed') ||
      err.message.includes('duplicate key value violates unique constraint')
    ));

  const isCheckConstraint =
    err.code === '23514' ||
    (typeof err.message === 'string' && (
      err.message.includes('CHECK constraint failed') ||
      err.message.includes('violates check constraint')
    ));

  const isDbConstraint = err.code === 'SQLITE_CONSTRAINT' || isUniqueConstraint || isCheckConstraint;

  let statusCode = err.statusCode || (isUniqueConstraint ? 409 : isCheckConstraint ? 400 : 500);
  let message = err.message || 'Error interno del servidor.';
  let details = Array.isArray(err.details) ? [...err.details] : [];

  if (isDbConstraint) {
    if (isUniqueConstraint || (err.message && err.message.includes('items.sku'))) {
      statusCode = 409;
      message = 'Conflicto: Ya existe un producto registrado con el SKU proporcionado.';
      details = ['El campo "sku" debe ser único en todo el inventario.'];
    } else if (isCheckConstraint) {
      statusCode = 400;
      message = 'Error de restricción: Los valores de stock o precio violan las reglas de integridad de la base de datos.';
      details = ['El stock debe ser >= 0 y el precio debe ser > 0.'];
    }
  }

  // Errores inesperados (5xx): registrar el detalle en el servidor y responder un mensaje genérico,
  // para no exponer al cliente mensajes internos de la base de datos o del entorno.
  if (statusCode >= 500) {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'ERROR',
      requestId: req.requestId,
      method: req.method,
      url: req.originalUrl,
      error: err.message,
      stack: err.stack
    }));
    message = 'Error interno del servidor.';
    details = [];
  }

  // Respuesta conforme al contrato estricto, incluyendo campos en español
  const errorResponse = Object.freeze({
    estado: 'error',
    status: 'error',
    codigo: statusCode,
    code: statusCode,
    mensaje: message,
    message,
    detalles: Object.freeze(details),
    details: Object.freeze(details),
    marcaTiempo: new Date().toISOString(),
    timestamp: new Date().toISOString()
  });

  res.status(statusCode).json(errorResponse);
};

module.exports = {
  AppError,
  notFoundHandler,
  errorHandler
};
