/**
 * @file backup_db.js
 * @description Script automatizado de respaldo de la base de datos de inventario.
 * Genera una instantánea verificada con hash SHA-256 (formato JSON + SQL Dump)
 * y aplica política de retención (conserva los últimos 10 respaldos).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { queryAll } = require('../src/config/database');
const { maskConnectionString, DATABASE_URL } = require('../src/config/env');

const BACKUP_DIR = path.resolve(__dirname, '../backups');
const MAX_BACKUPS = 10;

async function runBackup() {
  try {
    if (!fs.existsSync(BACKUP_DIR)) {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
    }

    const items = await queryAll('SELECT id, sku, nombre, stock, precio FROM items ORDER BY id ASC');
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');

    // 1. Generar volcado SQL transaccional reproducible
    const sqlLines = [
      '-- RESPALDO AUTOMATIZADO DE BASE DE DATOS DE INVENTARIO',
      `-- Fecha UTC: ${new Date().toISOString()}`,
      `-- Origen: ${maskConnectionString(DATABASE_URL)}`,
      `-- Total Registros: ${items.length}`,
      'BEGIN TRANSACTION;',
      'DELETE FROM items;'
    ];

    for (const item of items) {
      const safeSku = String(item.sku).replace(/'/g, "''");
      const safeNombre = String(item.nombre).replace(/'/g, "''");
      sqlLines.push(
        `INSERT INTO items (id, sku, nombre, stock, precio) VALUES (${Number(item.id)}, '${safeSku}', '${safeNombre}', ${Number(item.stock)}, ${Number(item.precio)});`
      );
    }
    sqlLines.push('COMMIT;\n');
    const sqlDump = sqlLines.join('\n');

    // 2. Calcular hash criptográfico SHA-256 de integridad
    const checksum = crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');

    const snapshotPayload = {
      metadata: {
        createdAt: new Date().toISOString(),
        source: maskConnectionString(DATABASE_URL),
        totalRecords: items.length,
        sha256Checksum: checksum
      },
      items
    };

    const jsonFile = path.join(BACKUP_DIR, `backup_${timestamp}.json`);
    const sqlFile = path.join(BACKUP_DIR, `backup_${timestamp}.sql`);
    const latestFile = path.join(BACKUP_DIR, 'latest_backup.metadata.json');

    fs.writeFileSync(jsonFile, JSON.stringify(snapshotPayload, null, 2), 'utf-8');
    fs.writeFileSync(sqlFile, sqlDump, 'utf-8');
    fs.writeFileSync(
      latestFile,
      JSON.stringify(
        {
          ...snapshotPayload.metadata,
          latestJsonFile: path.basename(jsonFile),
          latestSqlFile: path.basename(sqlFile)
        },
        null,
        2
      ),
      'utf-8'
    );

    // 3. Política de rotación: conservar máximo MAX_BACKUPS archivos .json/.sql
    const jsonBackups = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('backup_') && f.endsWith('.json'))
      .sort()
      .reverse();

    if (jsonBackups.length > MAX_BACKUPS) {
      for (const oldFile of jsonBackups.slice(MAX_BACKUPS)) {
        fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
        const matchingSql = oldFile.replace(/\.json$/, '.sql');
        if (fs.existsSync(path.join(BACKUP_DIR, matchingSql))) {
          fs.unlinkSync(path.join(BACKUP_DIR, matchingSql));
        }
      }
    }

    console.log('====================================================');
    console.log('✓ RESPALDO DE BASE DE DATOS COMPLETADO EXITOSAMENTE');
    console.log(`  • Registros respaldados : ${items.length}`);
    console.log(`  • Checksum SHA-256      : ${checksum}`);
    console.log(`  • Archivo JSON          : ${jsonFile}`);
    console.log(`  • Archivo SQL           : ${sqlFile}`);
    console.log('====================================================');
    process.exit(0);
  } catch (err) {
    console.error('[Backup Error] Falló la generación del respaldo:', err.message);
    process.exit(1);
  }
}

runBackup();
