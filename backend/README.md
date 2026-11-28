# 📦 Backend API REST de Inventario en Producción (Express + SQLite WAL / PostgreSQL + Socket.io)

Servidor Backend API REST preparado para **Despliegue en Producción**, con soporte de **HTTPS/HSTS**, **CORS por lista blanca**, **Puerto Dinámico (`PORT`)**, **Variables de Entorno sin Secretos**, **Health Check (`/health`)**, **Logs Estructurados y Métricas de Rendimiento P95 (`/api/metrics`)**, **Aprovisionamiento SQL de Mínimo Privilegio** y **Scripts Automatizados de Respaldo y Reversión (Rollback SHA-256)**.

---

## 🏛️ Estructura del Backend

```text
backend/
├── .env.example                     # Plantilla de variables de entorno sin secretos expuestos
├── .node-version                    # Fija Node.js 20 LTS para despliegues cloud (Render / Railway)
├── inventario.db                    # Base de datos SQLite3 en modo WAL con índices B-Tree
├── package.json                     # Scripts de arranque, pruebas, benchmark, backup y restore
├── scripts/
│   ├── backup_db.js                 # Respaldo transaccional (.sql + .json) firmado con SHA-256 y rotación
│   └── restore_db.js                # Reversión (Rollback) atómica de BD con verificación SHA-256
├── sql/
│   └── provision_least_privilege.sql # Script SQL de mínimo privilegio (DML only), rol de backup y SSL
├── test/
│   ├── test_endpoints.js            # Suite de pruebas unitarias y E2E (200, 201, 400, 404, 409)
│   └── benchmark_performance.js     # Suite de 2 pruebas de rendimiento (Concurrencia P95/ETag + Estrés SQL)
└── src/
    ├── app.js                       # Express, cabeceras OWASP HTTPS, CORS, /health y /api/metrics
    ├── server.js                    # HTTP Server en puerto dinámico y Socket.io en tiempo real
    ├── config/
    │   ├── env.js                   # Carga de variables de entorno y enmascaramiento (maskConnectionString)
    │   ├── database.js              # Abstracción dual PostgreSQL / SQLite3 WAL + índices + ping de salud
    │   └── seed.js                  # Semilla de datos iniciales
    ├── middlewares/
    │   ├── logger.js                # Logs estructurados JSON, X-Request-Id, X-Response-Time y métricas P95
    │   └── errorHandler.js          # Contrato uniforme de errores HTTP (SQLite y PostgreSQL)
    ├── routes/
    │   └── items.routes.js          # CRUD parametrizado, búsqueda (?q=), ETag (304) y exportación CSV/JSON
    └── utils/
        └── validator.js             # Funciones puras e inmutabilidad (Object.freeze)
```

---

## 🚀 Comandos Reproducibles (Pruebas, Benchmark, Respaldo y Reversión)

```bash
cd backend
npm install

# 1. Iniciar servidor en modo producción o desarrollo (Puerto dinámico PORT || 3000)
npm start

# 2. Ejecutar suite de pruebas funcionales y contrato de API
npm test

# 3. Ejecutar suite de 2 pruebas de rendimiento (Concurrencia 100 req P95/ETag + Estrés CRUD SQL)
npm run benchmark

# 4. Generar respaldo de Base de Datos verificado con hash SHA-256 (.sql y .json)
npm run db:backup

# 5. Ejecutar reversión / restauración atómica (Rollback) desde el último respaldo válido
npm run db:restore
```

---

## 🩺 Endpoints de Observabilidad, Seguridad y CRUD

| Método | Ruta | Descripción |
| :--- | :--- | :--- |
| `GET` | `/health` o `/api/health` | **Health Check:** Estado `UP`/`DOWN`, `uptimeSeconds`, latencia SQL en `ms`, motor activo y cadena de conexión **enmascarada sin secretos**. |
| `GET` | `/api/metrics` | **Métricas de Rendimiento:** Latencia promedio, **P50**, **P95**, **P99**, **Throughput (req/s)**, tasa de error 5xx y consumo de memoria `Heap`/`RSS`. |
| `GET` | `/api/items?q=` | Lista el inventario con filtrado indexado (`idx_items_sku`, `idx_items_nombre`) y soporte de caché condicional `ETag` (`304 Not Modified`). |
| `GET` | `/api/items/:id` | Obtiene un producto por su ID (`200 OK` o `404 Not Found`). |
| `POST` | `/api/items` | Registra un nuevo producto (`201 Created`, `400 Bad Request` o `409 Conflict` en SKU duplicado). |
| `PUT` | `/api/items/:id` | Actualiza un producto existente y emite evento WebSocket `inventario:cambio`. |
| `DELETE` | `/api/items/:id` | Elimina un producto del inventario y registra auditoría inmutable en sesión. |
| `GET` | `/api/items/session-audit` | Devuelve el historial inmutable de acciones realizadas en la sesión activa. |
| `GET` | `/api/items/export?format=csv\|json` | Descarga el inventario completo como archivo adjunto `.csv` o `.json`. |
