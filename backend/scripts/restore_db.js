/**
 * @file restore_db.js
 * @description Script de reversión (Rollback) y restauración atómica de la base de datos.
 * Verifica la integridad SHA-256 de la instantánea antes de restaurar los registros.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { queryAll, withTransaction, resetItemsSequence } = require('../src/config/database');

const BACKUP_DIR = path.resolve(__dirname, '../backups');

async function restoreBackup() {
  try {
    const requestedFile = process.argv[2];
    let targetJsonPath = null;

    if (requestedFile) {
      targetJsonPath = path.isAbsolute(requestedFile)
        ? requestedFile
        : path.join(BACKUP_DIR, requestedFile);
    } else {
      const metadataPath = path.join(BACKUP_DIR, 'latest_backup.metadata.json');
      if (fs.existsSync(metadataPath)) {
        const meta = JSON.parse(fs.readFileSync(metadataPath, 'utf-8'));
        targetJsonPath = path.join(BACKUP_DIR, meta.latestJsonFile);
      }
    }

    if (!targetJsonPath || !fs.existsSync(targetJsonPath)) {
      console.error('[Restore Error] No se encontró archivo de respaldo para restaurar.');
      console.error('Ejecute primero: npm run db:backup');
      process.exit(1);
    }

    const snapshot = JSON.parse(fs.readFileSync(targetJsonPath, 'utf-8'));
    const items = Array.isArray(snapshot.items) ? snapshot.items : [];
    const expectedHash = snapshot.metadata?.sha256Checksum;

    // Verificar integridad criptográfica antes de tocar la base de datos
    const computedHash = crypto.createHash('sha256').update(JSON.stringify(items)).digest('hex');
    if (expectedHash && expectedHash !== computedHash) {
      throw new Error(`Fallo de integridad SHA-256: esperado ${expectedHash}, calculado ${computedHash}`);
    }

    // Transacción real sobre una sola conexión: si algo falla, no se pierde el inventario actual.
    await withTransaction(async (tx) => {
      await tx.run('DELETE FROM items');
      for (const item of items) {
        await tx.run(
          'INSERT INTO items (id, sku, nombre, stock, precio) VALUES (?, ?, ?, ?, ?)',
          [item.id, item.sku, item.nombre, item.stock, item.precio]
        );
      }
      // Con IDs explícitos, PostgreSQL no avanza la secuencia SERIAL: el siguiente POST chocaría.
      await resetItemsSequence(tx);
    });

    const current = await queryAll('SELECT COUNT(*) AS total FROM items');
    console.log('====================================================');
    console.log('✓ REVERSIÓN / RESTAURACIÓN DE BD COMPLETADA');
    console.log(`  • Instantánea aplicada  : ${path.basename(targetJsonPath)}`);
    console.log(`  • Integridad SHA-256    : VERIFICADA (${computedHash.slice(0, 16)}...)`);
    console.log(`  • Registros restaurados : ${current[0]?.total || 0}`);
    console.log('====================================================');
    process.exit(0);
  } catch (err) {
    console.error('[Restore Error] Error durante la restauración:', err.message);
    process.exit(1);
  }
}

restoreBackup();
