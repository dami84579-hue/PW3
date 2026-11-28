# 📦 Solución Full-Stack en Producción: SPA/PWA (Vue 3) + API REST (Express) + Base de Datos

> **Actividad de Despliegue en Producción y Observabilidad**  
> Construcción de producción, variables de entorno sin secretos, aprovisionamiento de base de datos con mínimo privilegio, respaldos con verificación SHA-256, pipeline CI/CD con estrategia de reversión (Rollback), HTTPS, Health Check, Logs estructurados y Pruebas de Rendimiento.

---

## 🌐 1. URLs Funcionales y Endpoints de Producción

| Componente | Plataforma | URL Funcional en Producción | Propósito |
| :--- | :--- | :--- | :--- |
| **Frontend SPA / PWA** | Vercel | **https://pw-3-weld.vercel.app/** | Catálogo, CRUD, Auditoría, Observabilidad y Modo Offline |
| **Backend API REST** | Render | **https://pw4.onrender.com/api/items** | Endpoints CRUD, Búsqueda Indexada y Exportación CSV/JSON |
| **Monitor WebSocket** | Render | **https://pw4.onrender.com/** | Panel Backend y Monitor Socket.io en tiempo real |
| **Health Check** | Render | **https://pw4.onrender.com/health** | Estado de API (`UP`), latencia SQL y conexión enmascarada |
| **Métricas de Rendimiento** | Render | **https://pw4.onrender.com/api/metrics** | Latencia P50/P95/P99, Throughput (RPS) y Memoria |
| **Repositorio GitHub** | GitHub | **https://github.com/dami84579-hue/PW3** | Código fuente, pipeline CI/CD y scripts de aprovisionamiento |

---

## 🏛️ 2. Estructura del Proyecto

```text
PW3/
├── .github/workflows/
│   └── ci-cd.yml                      # Pipeline CI/CD: Auditoría de secretos, Tests, Benchmark, Build y Rollback
├── backend/
│   ├── scripts/
│   │   ├── backup_db.js               # Respaldo automatizado (.sql + .json) con checksum SHA-256 y rotación
│   │   └── restore_db.js              # Estrategia de reversión (Rollback) transaccional de Base de Datos
│   ├── sql/
│   │   └── provision_least_privilege.sql # Aprovisionamiento SQL con usuario de mínimo privilegio y SSL
│   ├── src/
│   │   ├── config/
│   │   │   ├── env.js                 # Carga de variables de entorno y enmascaramiento de secretos
│   │   │   ├── database.js            # Conexión SQLite WAL / PostgreSQL, índices B-Tree y ping de salud
│   │   │   └── seed.js                # Datos semilla reproducibles
│   │   ├── middlewares/
│   │   │   ├── logger.js              # Logs estructurados JSON, X-Request-Id, X-Response-Time y métricas P95
│   │   │   └── errorHandler.js        # Contrato uniforme de errores HTTP (400, 404, 409, 500)
│   │   ├── routes/items.routes.js     # CRUD parametrizado, caché condicional ETag (304) y exportación
│   │   ├── app.js                     # Express con HTTPS/HSTS, CORS por lista blanca, /health y /api/metrics
│   │   └── server.js                  # Servidor HTTP con puerto dinámico (PORT) y Socket.io
│   ├── test/
│   │   ├── test_endpoints.js          # Suite de pruebas unitarias y de integración E2E
│   │   └── benchmark_performance.js   # Suite de 2 pruebas de rendimiento (Concurrencia P95/ETag + Estrés SQL)
│   └── .env.example                   # Evidencia de configuración de backend sin secretos expuestos
├── frontend/
│   ├── public/
│   │   ├── manifest.webmanifest       # Manifiesto de instalación PWA
│   │   └── sw.js                      # Service Worker (Cache-First App Shell / Network-First API)
│   ├── src/
│   │   ├── components/                # Dumb Components (ConfirmModal, ItemCard, ItemForm, Navbar, StatusFeedback)
│   │   ├── views/                     # Smart Views (InventoryView, AuditView con panel Health/Metrics, etc.)
│   │   └── services/                  # apiClient.js (VITE_API_URL + AbortController) e itemsService.js
│   ├── vercel.json                    # Configuración de producción y cabeceras HTTPS para Vercel
│   ├── netlify.toml                   # Configuración de producción y cabeceras HTTPS para Netlify
│   └── .env.example                   # Evidencia de configuración de frontend sin secretos expuestos
├── render.yaml                        # Blueprint Infrastructure-as-Code para despliegue en Render
├── .gitignore                         # Reglas estrictas para excluir archivos .env y respaldos locales
├── INFORME_TECNICO.md                 # Informe técnico de 2 páginas (Arquitectura, Pruebas y Plan de Mejora)
└── package.json                       # Scripts maestros de automatización
```

---

## 🔐 3. Evidencia de Configuración sin Secretos

1. **Separación de Código y Configuración:** Ninguna clave secreta ni contraseña se almacena en el código fuente. El módulo [`backend/src/config/env.js`](./backend/src/config/env.js) lee `PORT`, `DATABASE_URL`, `SESSION_SECRET`, `CORS_ORIGINS` y `ENFORCE_HTTPS` desde el entorno.
2. **Enmascaramiento Automático (`maskConnectionString`):** El endpoint `GET /health` y los logs enmascaran cualquier credencial en la cadena de conexión (`postgresql://inventario_app_user:****@host/db`).
3. **Plantillas Versionadas:** Se incluyen [`backend/.env.example`](./backend/.env.example) y [`frontend/.env.example`](./frontend/.env.example) como referencia, mientras que [`.gitignore`](./.gitignore) bloquea la subida de `.env` y el primer job de GitHub Actions (`security-audit`) aborta el pipeline si detecta un `.env` en Git.

---

## 🗄️ 4. Aprovisionamiento de Base de Datos, Respaldo y Reversión (Rollback)

* **Mínimo Privilegio y Reglas de Acceso:** El script [`backend/sql/provision_least_privilege.sql`](./backend/sql/provision_least_privilege.sql) aprovisiona el rol `inventario_app_user` con permisos estrictamente limitados a `SELECT, INSERT, UPDATE, DELETE` sobre la tabla `items` (sin permisos `DROP`, `ALTER` ni `SUPERUSER`), timeout de consulta de `5s` y conexión cifrada obligatoria (`sslmode=require`).
* **Generar Respaldo Verificado (SHA-256):**
  ```bash
  npm run db:backup
  ```
  Genera un volcado `.sql` y `.json` en `backend/backups/` firmado con hash SHA-256 y conserva automáticamente las últimas 10 instantáneas.
* **Ejecutar Reversión / Restauración Atómica (Rollback de BD):**
  ```bash
  npm run db:restore
  ```
  Verifica el hash SHA-256 del último respaldo válido y restaura los datos dentro de una transacción atómica (`BEGIN TRANSACTION ... COMMIT`).

---

## 🧪 5. Flujo Reproducible de Pruebas, Benchmark de Rendimiento y Build

Desde la raíz del proyecto puedes ejecutar todo el flujo automatizado con los siguientes comandos:

```bash
# 1. Ejecutar suite de pruebas funcionales y contrato de API (200, 201, 400, 404, 409)
npm run test:backend

# 2. Ejecutar suite de 2 pruebas de rendimiento (Concurrencia 100 req P95/ETag + Estrés CRUD Indexado)
npm run benchmark

# 3. Compilar versión optimizada de producción del Frontend (frontend/dist)
npm run build:frontend

# 4. Verificación integral de CI (Benchmark + Build de Producción en un solo paso)
npm run ci:verify
```

---

## ☁️ 6. Guía Paso a Paso para Publicar en Internet (Render + Vercel)

### Paso A: Desplegar Backend + Base de Datos en Render
1. Sube este repositorio a tu cuenta de **GitHub**.
2. En [Render.com](https://render.com/), haz clic en **New +** $\rightarrow$ **Blueprint** (o **Web Service**) y selecciona tu repositorio.
3. Si usas **Web Service** manual:
   * **Root Directory:** `backend`
   * **Build Command:** `npm install`
   * **Start Command:** `npm start`
   * **Advanced $\rightarrow$ Health Check Path:** `/health`
4. En **Environment Variables**, haz clic en **`Add from .env`** y pega:
   ```env
   NODE_VERSION=20
   NODE_ENV=production
   ENFORCE_HTTPS=true
   LOG_LEVEL=info
   DATABASE_URL=sqlite://./inventario.db
   CORS_ORIGINS=https://pw-3-weld.vercel.app,http://localhost:5173
   SESSION_SECRET=9f8e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e
   ```
   *(Una vez desplegado el Frontend en Vercel, puedes reemplazar `CORS_ORIGINS=*` por el dominio exacto de tu app en Vercel, ej. `https://tu-proyecto.vercel.app`, o conectar una instancia PostgreSQL cambiando `DATABASE_URL`).*

### Paso B: Desplegar Frontend SPA/PWA en Vercel
1. En [Vercel.com](https://vercel.com/), haz clic en **Add New...** $\rightarrow$ **Project** e importa el mismo repositorio de GitHub.
2. Configura:
   * **Framework Preset:** `Vite`
   * **Root Directory:** `frontend`
3. En **Environment Variables**, agrega:
   * `VITE_API_URL` = `https://pw4.onrender.com/api`
   * `VITE_WS_URL` = `https://pw4.onrender.com`
4. Haz clic en **Deploy**. Una vez publicado, entra a la pestaña **Auditoría & Exportación** de la aplicación web para visualizar en vivo las tarjetas de **Health Check (`/api/health`)** y **Métricas de Rendimiento (`/api/metrics`)**.
