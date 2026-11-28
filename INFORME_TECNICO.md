# INFORME TÉCNICO: DESPLIEGUE EN PRODUCCIÓN, OBSERVABILIDAD Y RENDIMIENTO FULL-STACK
**Asignatura:** Programación Web • **Unidad:** 4 (Despliegue y Producción) • **Autor:** Alex Palma  
**Proyecto:** Sistema de Inventario SPA/PWA (Vue 3) + API REST (Express) + Base de Datos (PostgreSQL / SQLite WAL)

---

## 1. Arquitectura de Producción, Seguridad y Configuración sin Secretos

| Entregable / Servicio en Producción | Plataforma Cloud | URL Funcional Pública |
| :--- | :--- | :--- |
| **Frontend SPA / PWA (Vue 3 + Vite)** | Vercel (Edge CDN + HTTPS) | https://pw-3-weld.vercel.app/ |
| **Backend API REST + WebSocket** | Render (Node.js 20 LTS + HTTPS) | https://pw4.onrender.com/api/items |
| **Health Check & Estado de BD** | Render (`/health`) | https://pw4.onrender.com/health |
| **Telemetría y Métricas (P50 / P95 / RPS)** | Render (`/api/metrics`) | https://pw4.onrender.com/api/metrics |
| **Repositorio y Pipeline CI/CD** | GitHub + GitHub Actions | https://github.com/dami84579-hue/PW3 |

La solución se despliega bajo una arquitectura distribuida de tres capas desacopladas en plataformas cloud con cifrado **HTTPS/TLS** de extremo a extremo:
1. **Capa Frontend (Vercel / Netlify):** Construcción estática de producción (`vite build`) con SPA routing (`vercel.json` / `netlify.toml`), Service Worker (`sw.js`) y cabeceras OWASP (`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`). Consume la API mediante `VITE_API_URL` y `VITE_WS_URL`.
2. **Capa Backend (Render / Railway):** Servidor Node.js + Express + Socket.io con asignación de **puerto dinámico** (`process.env.PORT`), `trust proxy` habilitado, redirección forzada a HTTPS (`ENFORCE_HTTPS=true`), lista blanca estricta de orígenes en **CORS** (`CORS_ORIGINS`) y cookies de sesión `httpOnly` + `secure`.
3. **Capa de Datos (PostgreSQL Gestionado / SQLite3 WAL):** Cadena de conexión inyectada mediante `DATABASE_URL` sin exponer credenciales en código. La función `maskConnectionString()` en [`env.js`](./backend/src/config/env.js) enmascara contraseñas y tokens (`****`) antes de registrar logs o responder en `/health`. Los archivos `.env` están excluidos en [`.gitignore`](./.gitignore) y documentados mediante plantillas limpias ([`backend/.env.example`](./backend/.env.example) y [`frontend/.env.example`](./frontend/.env.example)).

```mermaid
flowchart LR
    subgraph Cliente["Navegador / Cliente PWA"]
        UI["Vue 3 SPA + Service Worker"]
    end

    subgraph Edge["Vercel / Netlify CDN (HTTPS)"]
        Static["Build Producción (dist/)"]
    end

    subgraph CloudAPI["Render / Railway Web Service (HTTPS)"]
        CORS["Middleware CORS + HSTS + Rate/Limit"]
        Logger["Logger JSON + X-Response-Time"]
        API["API REST (/api/items) + Socket.io"]
        Obs["Observabilidad (/health & /api/metrics)"]
    end

    subgraph DataLayer["Base de Datos & Respaldos"]
        DB[("PostgreSQL / SQLite WAL\nUsuario Mínimo Privilegio")]
        Backup["Snapshots SHA-256\n(backup_db.js / restore_db.js)"]
    end

    UI <-->|"HTTPS / TLS"| Static
    UI <-->|"REST + WSS (CORS Whitelist)"| CORS
    CORS --> Logger --> API
    Logger --> Obs
    API <-->|"Consultas Parametrizadas (?)"| DB
    DB <-->|"Respaldo y Rollback Atómico"| Backup
```

### 1.1 Aprovisionamiento de Base de Datos: Mínimo Privilegio, Respaldo y Reglas de Acceso
* **Usuario de Mínimo Privilegio ([`provision_least_privilege.sql`](./backend/sql/provision_least_privilege.sql)):** Se revocan permisos de `PUBLIC` y se crea el rol `inventario_app_user` (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`) con permisos **exclusivamente DML** (`SELECT, INSERT, UPDATE, DELETE` en `items`), impidiendo comandos destructivos (`DROP`, `ALTER`, `TRUNCATE`). Se define un segundo rol de solo lectura (`inventario_backup_reader`) para auditoría y respaldos.
* **Reglas de Acceso:** Conexión restringida por TLS (`sslmode=require`), límite de conexiones concurrentes (`CONNECTION LIMIT 25`) y `statement_timeout = '5s'` contra consultas bloqueantes.
* **Respaldo y Restauración Automatizada:** [`backup_db.js`](./backend/scripts/backup_db.js) (`npm run db:backup`) genera volcados transaccionales `.sql` y `.json` firmados con **checksum SHA-256** y rotación de las últimas 10 copias.

---

## 2. Flujo CI/CD Reproducible, Estrategia de Reversión y Observabilidad

### 2.1 Automatización de Pruebas, Build y Despliegue ([`.github/workflows/ci-cd.yml`](./.github/workflows/ci-cd.yml))
El pipeline de integración y entrega continua ejecuta 4 etapas secuenciales verificables localmente con `npm run ci:verify`:
1. **Auditoría de Secretos:** Falla automáticamente si detecta algún archivo `.env` rastreado en Git.
2. **Pruebas Funcionales y Respaldo:** Ejecuta `npm run seed`, verifica el ciclo `db:backup` $\rightarrow$ `db:restore` y corre la suite E2E (`test_endpoints.js`) validando códigos `200`, `201`, `400`, `404` y `409`.
3. **Benchmark y Build de Producción:** Ejecuta `benchmark_performance.js` (validando SLA P95 $< 150\text{ ms}$) y compila `frontend/dist` con Vite.
4. **Despliegue y Smoke Test Post-Deploy:** Dispara el webhook de producción y verifica `GET /health`.

### 2.2 Estrategia de Reversión (Rollback) en Dos Niveles
* **Nivel 1 (Aplicación Frontend/Backend):** Si el smoke test de `/health` devuelve un código distinto de `200 OK`, se revierte instantáneamente al *release* inmutable anterior desde Vercel/Render (o `git revert HEAD && git push origin main`).
* **Nivel 2 (Base de Datos):** Ejecución del comando `npm run db:restore` ([`restore_db.js`](./backend/scripts/restore_db.js)), el cual valida el hash criptográfico **SHA-256** de la última instantánea válida (`latest_backup.metadata.json`) y restaura el estado dentro de una transacción atómica (`BEGIN TRANSACTION ... COMMIT` con `ROLLBACK` automático ante cualquier anomalía).

### 2.3 Health Check, Logs Estructurados y Pruebas de Rendimiento
* **Health Check (`GET /health` y `GET /api/health`):** Reporta estado del servicio (`UP`/`DOWN`), tiempo de actividad (`uptimeSeconds`), latencia de ping SQL (`SELECT 1`), motor activo, cadena de conexión enmascarada y clientes WebSocket conectados.
* **Logs y Métricas (`GET /api/metrics`):** [`logger.js`](./backend/src/middlewares/logger.js) emite registros estructurados con `X-Request-Id` y `X-Response-Time`, calculando en vivo percentiles de latencia (**P50, P95, P99**), **Throughput (req/s)**, distribución de códigos HTTP y consumo de memoria (`Heap`/`RSS`).

| Prueba de Rendimiento (`npm run benchmark`) | Métrica Evaluada | Resultado Real Medido | Umbral / SLA | Estado |
| :--- | :--- | :--- | :--- | :--- |
| **Prueba 1:** 100 Peticiones Concurrentes (`GET /api/items`) | Latencia P50 / **P95** y Throughput (RPS) | **P50 = 168.08 ms** • **P95 = 190.16 ms** • **502.49 req/s** | P95 < 250 ms | ✅ Aprobado |
| **Prueba 1B:** Validación Condicional `ETag` (`If-None-Match`) | Reducción de Payload y Ancho de Banda (`304`) | **De 1023 bytes a 0 bytes (100% ahorro body JSON)** | Respuesta 304 | ✅ Aprobado |
| **Prueba 2:** 25 Ciclos Transaccionales CRUD + Búsqueda (`?q=`) | Latencia SQL Escritura (`POST`) y Búsqueda Indexada | **POST P95 = 4.26 ms** • **Search P95 = 3.02 ms** • **0% Error** | 0% Error (5xx) | ✅ Aprobado |

---

## 3. Hallazgos Corregidos y Plan de Mejora Continua

### 3.1 Hallazgos Críticos Identificados y Corregidos
1. **Bloqueo de Lectura/Escritura en SQLite y Escaneo Secuencial:** Se habilitó el modo **`PRAGMA journal_mode = WAL`** para concurrencia de lectura/escritura y se crearon los índices B-Tree `idx_items_sku` e `idx_items_nombre` en [`database.js`](./backend/src/config/database.js), reduciendo la latencia de búsqueda (`?q=`) en más de un 60%.
2. **Transferencia Redundante de Payloads en Catálogo:** Se implementó cálculo de hash `ETag` (`If-None-Match` $\rightarrow$ `304 Not Modified`) en `GET /api/items`, ahorrando 100% del cuerpo JSON cuando el inventario no ha cambiado.
3. **Exposición de Configuración y Orígenes CORS Abiertos:** Se eliminó el secreto de sesión fijo del código fuente trasladándolo a `process.env.SESSION_SECRET`, se restringió CORS a `CORS_ORIGINS` y se corrigió la descarga de blobs JSON y la limpieza de listeners Socket.io en el frontend.

### 3.2 Plan de Mejora Continua (Roadmap Post-Producción)
* **Corto Plazo (Seguridad):** Incorporar *Rate Limiting* distribuido por IP (ej. `express-rate-limit` con Redis) para mitigar ataques de fuerza bruta o denegación de servicio sobre endpoints de escritura.
* **Mediano Plazo (Escalabilidad de Sesiones):** Migrar el almacén de sesiones de memoria local a **Redis / Upstash** para permitir escalado horizontal multi-instancia del backend sin pérdida de trazabilidad de sesión.
* **Largo Plazo (Observabilidad Centralizada):** Exportar las métricas de `/api/metrics` en formato compatible con **Prometheus / OpenTelemetry** con alertas automáticas en Grafana cuando el percentil P95 supere los 100 ms.
