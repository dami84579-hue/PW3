/**
 * @file database.js
 * @description Capa de abstracción de Base de Datos con soporte dual para:
 * 1. PostgreSQL gestionado en la nube (Neon, Supabase, Render Postgres) cuando DATABASE_URL inicia con postgres:// o postgresql://
 * 2. SQLite3 local/embebido en modo WAL de alto rendimiento cuando DATABASE_URL inicia con sqlite:// o por defecto.
 * Incluye creación automática de esquema, índices B-Tree y verificación de salud (/health) sin exponer secretos.
 */

const sqlite3 = require('sqlite3').verbose();
const { DB_PATH, DATABASE_URL, DATABASE_SSL, maskConnectionString } = require('./env');

const isPostgres = /^postgres(ql)?:\/\//i.test(DATABASE_URL);

let db = null;
let pgPool = null;
// Promesa de inicialización del esquema en PostgreSQL: toda consulta la espera para evitar
// ejecutar SELECT/INSERT antes de que exista la tabla (p. ej. el seed en una base nueva).
let pgReady = Promise.resolve();

/**
 * Convierte marcadores de posición '?' (estilo SQLite) a '$1, $2...' (estilo PostgreSQL).
 * @param {string} sql
 * @returns {string}
 */
function toPgSql(sql) {
  let idx = 0;
  return sql.replace(/\?/g, () => `$${++idx}`);
}

if (isPostgres) {
  const { Pool } = require('pg');
  pgPool = new Pool({
    connectionString: DATABASE_URL,
    ssl: DATABASE_SSL ? { rejectUnauthorized: false } : false,
    max: 15,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000
  });

  pgReady = pgPool.query(`
      CREATE TABLE IF NOT EXISTS items (
        id SERIAL PRIMARY KEY,
        sku VARCHAR(50) UNIQUE NOT NULL,
        nombre VARCHAR(100) NOT NULL,
        stock INTEGER NOT NULL CHECK(stock >= 0),
        precio NUMERIC(12, 2) NOT NULL CHECK(precio > 0)
      );
      CREATE INDEX IF NOT EXISTS idx_items_sku ON items(sku);
      CREATE INDEX IF NOT EXISTS idx_items_nombre ON items(nombre);
    `).then(() => {
      console.log(`[DB] Conectado exitosamente a PostgreSQL (${maskConnectionString(DATABASE_URL)})`);
    });
  // Con un usuario de mínimo privilegio (solo DML, ver sql/provision_least_privilege.sql) el
  // CREATE TABLE/INDEX falla por permisos aunque la tabla ya exista: se registra y se continúa.
  // Si la tabla realmente no existe, las consultas fallarán con un error explícito.
  pgReady = pgReady.catch((err) => {
    console.warn('[DB] No se pudo crear/verificar el esquema (normal con usuario de mínimo privilegio):', err.message);
  });
} else {
  db = new sqlite3.Database(DB_PATH, (err) => {
    if (err) {
      console.error('[DB Error] No se pudo conectar a la base de datos SQLite:', err.message);
    } else {
      console.log(`[DB] Conectado exitosamente (${maskConnectionString(DATABASE_URL)}) -> ${DB_PATH}`);
    }
  });

  // Inicialización de esquema, optimización WAL e índices para rendimiento de consultas en SQLite3
  db.serialize(() => {
    db.run('PRAGMA journal_mode = WAL;');
    db.run('PRAGMA synchronous = NORMAL;');
    db.run('PRAGMA foreign_keys = ON;');

    db.run(`
      CREATE TABLE IF NOT EXISTS items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        sku TEXT UNIQUE NOT NULL,
        nombre TEXT NOT NULL,
        stock INTEGER NOT NULL CHECK(stock >= 0),
        precio REAL NOT NULL CHECK(precio > 0)
      )
    `, (err) => {
      if (err) {
        console.error('[DB Error] Error al crear la tabla items:', err.message);
      } else {
        console.log('[DB] Tabla "items" verificada/creada correctamente con restricciones CHECK y UNIQUE.');
      }
    });

    // Hallazgo de rendimiento corregido: Índices en columnas de filtrado y ordenamiento frecuente
    db.run('CREATE INDEX IF NOT EXISTS idx_items_sku ON items(sku);');
    db.run('CREATE INDEX IF NOT EXISTS idx_items_nombre ON items(nombre);');
  });
}

/**
 * Normaliza tipos numéricos devueltos por PostgreSQL (NUMERIC suele volver como string).
 */
function normalizeRow(row) {
  if (!row) return null;
  return {
    ...row,
    id: row.id !== undefined ? Number(row.id) : row.id,
    stock: row.stock !== undefined ? Number(row.stock) : row.stock,
    precio: row.precio !== undefined ? Number(row.precio) : row.precio
  };
}

/**
 * Ejecuta una consulta SQL de tipo SELECT para múltiples registros.
 * @param {string} sql 
 * @param {Array} params 
 * @returns {Promise<Array>}
 */
const queryAll = async (sql, params = []) => {
  if (isPostgres) {
    await pgReady;
    const res = await pgPool.query(toPgSql(sql), params);
    return (res.rows || []).map(normalizeRow);
  }
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
};

/**
 * Ejecuta una consulta SQL de tipo SELECT para un único registro.
 * @param {string} sql 
 * @param {Array} params 
 * @returns {Promise<Object|null>}
 */
const queryGet = async (sql, params = []) => {
  if (isPostgres) {
    await pgReady;
    const res = await pgPool.query(toPgSql(sql), params);
    return res.rows?.[0] ? normalizeRow(res.rows[0]) : null;
  }
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row || null);
    });
  });
};

/**
 * Ejecuta una consulta SQL de tipo INSERT, UPDATE o DELETE.
 * @param {string} sql 
 * @param {Array} params 
 * @returns {Promise<{ lastID: number, changes: number }>}
 */
const queryRun = async (sql, params = []) => {
  if (isPostgres) {
    await pgReady;
    return pgRun(pgPool, sql, params);
  }
  return sqliteRun(sql, params);
};

/**
 * Ejecuta INSERT/UPDATE/DELETE en PostgreSQL sobre un pool o un cliente dedicado.
 * Añade RETURNING id a los INSERT para obtener lastID.
 */
async function pgRun(executor, sql, params = []) {
  let pgSql = toPgSql(sql.trim().replace(/;\s*$/, ''));
  const isInsert = /^INSERT\s+INTO/i.test(pgSql) && !/RETURNING\s+/i.test(pgSql);
  if (isInsert) {
    pgSql = `${pgSql} RETURNING id`;
  }
  const res = await executor.query(pgSql, params);
  return {
    lastID: isInsert && res.rows?.[0]?.id ? Number(res.rows[0].id) : 0,
    changes: res.rowCount || 0
  };
}

function sqliteRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({
        lastID: this.lastID,
        changes: this.changes
      });
    });
  });
}

/**
 * Ejecuta `work` dentro de una transacción real.
 * En PostgreSQL usa un único cliente del pool (BEGIN/COMMIT sobre el pool podrían ir por
 * conexiones distintas y no formarían una transacción). En SQLite hay una sola conexión.
 * @param {(tx: { run: Function, all: Function }) => Promise<any>} work
 */
const withTransaction = async (work) => {
  if (isPostgres) {
    await pgReady;
    const client = await pgPool.connect();
    const tx = {
      run: (sql, params) => pgRun(client, sql, params),
      all: async (sql, params = []) => (await client.query(toPgSql(sql), params)).rows.map(normalizeRow)
    };
    try {
      await client.query('BEGIN');
      const result = await work(tx);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const tx = { run: sqliteRun, all: queryAll };
  await sqliteRun('BEGIN TRANSACTION');
  try {
    const result = await work(tx);
    await sqliteRun('COMMIT');
    return result;
  } catch (err) {
    await sqliteRun('ROLLBACK').catch(() => {});
    throw err;
  }
};

/**
 * Reajusta la secuencia SERIAL de items.id tras insertar IDs explícitos (solo PostgreSQL;
 * SQLite AUTOINCREMENT ya continúa desde el máximo).
 */
const resetItemsSequence = async (tx) => {
  if (!isPostgres) return;
  await tx.all(
    "SELECT setval(pg_get_serial_sequence('items', 'id'), COALESCE((SELECT MAX(id) FROM items), 1), (SELECT MAX(id) FROM items) IS NOT NULL)"
  );
};

/**
 * Verifica la disponibilidad y latencia de la base de datos para el endpoint /health.
 * @returns {Promise<{ status: string, latencyMs: number, totalItems: number, connection: string }>}
 */
const checkDatabaseHealth = async () => {
  const start = process.hrtime.bigint();
  try {
    const row = await queryGet('SELECT 1 AS ok, (SELECT COUNT(*) FROM items) AS totalItems');
    const latencyMs = Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(2));
    const total = row?.totalItems ?? row?.totalitems ?? 0;
    return {
      status: row && Number(row.ok) === 1 ? 'UP' : 'DEGRADED',
      engine: isPostgres ? 'PostgreSQL (Managed Cloud)' : 'SQLite3 (WAL + B-Tree Indexes)',
      connection: maskConnectionString(DATABASE_URL),
      latencyMs,
      totalItems: Number(total)
    };
  } catch (err) {
    const latencyMs = Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(2));
    return {
      status: 'DOWN',
      engine: isPostgres ? 'PostgreSQL' : 'SQLite3',
      connection: maskConnectionString(DATABASE_URL),
      latencyMs,
      error: err.message
    };
  }
};

module.exports = Object.freeze({
  db,
  queryAll,
  queryGet,
  queryRun,
  withTransaction,
  resetItemsSequence,
  checkDatabaseHealth
});
