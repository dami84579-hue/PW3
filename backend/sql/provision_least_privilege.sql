-- =============================================================================
-- SCRIPT DE APROVISIONAMIENTO DE BASE DE DATOS Y PRINCIPIO DE MÍNIMO PRIVILEGIO
-- Compatible con PostgreSQL Gestionado (Neon / Supabase / Render PostgreSQL)
-- =============================================================================

-- 1. Creación del esquema e índices de alto rendimiento
CREATE TABLE IF NOT EXISTS items (
    id SERIAL PRIMARY KEY,
    sku VARCHAR(50) UNIQUE NOT NULL,
    nombre VARCHAR(100) NOT NULL,
    stock INTEGER NOT NULL CHECK (stock >= 0),
    precio NUMERIC(12, 2) NOT NULL CHECK (precio > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_items_sku ON items (sku);
CREATE INDEX IF NOT EXISTS idx_items_nombre ON items (nombre);

-- 2. Revocar permisos públicos por defecto (Hardening de Acceso)
REVOKE ALL ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;

-- 3. Creación de Usuario de Aplicación con MÍNIMO PRIVILEGIO (DML únicamente)
-- Nota: La contraseña real se inyecta desde el gestor de secretos del proveedor cloud.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'inventario_app_user') THEN
    CREATE ROLE inventario_app_user WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      NOINHERIT
      NOREPLICATION
      CONNECTION LIMIT 25
      PASSWORD 'REEMPLAZAR_DESDE_GESTOR_DE_SECRETOS';
  END IF;
END
$$;

-- Otorgar exclusivamente permisos de lectura/escritura sobre la tabla items (PROHIBIDO DROP, ALTER, TRUNCATE)
GRANT CONNECT ON DATABASE inventario_prod TO inventario_app_user;
GRANT USAGE ON SCHEMA public TO inventario_app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE items TO inventario_app_user;
GRANT USAGE, SELECT ON SEQUENCE items_id_seq TO inventario_app_user;

-- 4. Creación de Usuario Exclusivo de Respaldo / Auditoría (Solo Lectura)
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'inventario_backup_reader') THEN
    CREATE ROLE inventario_backup_reader WITH
      LOGIN
      NOSUPERUSER
      NOCREATEDB
      NOCREATEROLE
      CONNECTION LIMIT 5
      PASSWORD 'REEMPLAZAR_DESDE_GESTOR_DE_SECRETOS';
  END IF;
END
$$;

GRANT CONNECT ON DATABASE inventario_prod TO inventario_backup_reader;
GRANT USAGE ON SCHEMA public TO inventario_backup_reader;
GRANT SELECT ON TABLE items TO inventario_backup_reader;

-- 5. Regla de Acceso Seguro: Exigir conexiones cifradas TLS/SSL
-- En pg_hba.conf del proveedor cloud se aplica:
-- hostssl inventario_prod inventario_app_user 0.0.0.0/0 scram-sha-256
ALTER ROLE inventario_app_user SET statement_timeout = '5s';
ALTER ROLE inventario_app_user SET idle_in_transaction_session_timeout = '10s';
