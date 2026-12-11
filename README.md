# LesGo ERP — Módulo de Logística y Transporte
**Sprint 2: Desarrollo Inicial MVP**  
*Asignatura: Sistemas de Información II — Universidad Católica del Norte (UCN)*  
*Grupo 6: Maximiliano Pizarro, Máximo Sazo, Nicolás Rojas, Daniela Infante, Javier Catalán, Bastián Salinas.*

---

## Resumen del Proyecto

Este módulo implementa la solución integral de **Logística y Transporte** para el ERP de **"LesGo"** (tienda especializada en sets emblemáticos de LEGO). Cubre el ciclo completo desde la validación de órdenes de trabajo recolectadas (*picking*), cubicación volumétrica en tiempo real, selección de transportistas y emisión de Guías de Despacho con confirmación del egreso de stock en la API de Inventario, hasta la consola de seguimiento y bitácora cronológica (*tracking*).

---

## Stack Tecnológico y Arquitectura

- **Frontend (`client/`)**:
  - React 18 + TypeScript + Vite + Tailwind CSS.
  - Identidad corporativa LEGO: Navbar rojo (`#e52521`), almenas blancas inferiores estilo bloques LEGO y tipografía LesGo. El Navbar muestra el nombre, el rol y el cargo del usuario de la sesión (cuenta de RRHH).
  - Cubicación interactiva con cálculo en tiempo real de peso volumétrico y facturable.
- **Backend (`server/`)**:
  - Node.js + Express + TypeScript.
  - Arquitectura Limpia por capas:
    - `src/domain/cubicacion.ts`: Lógica pura de dominio y reglas matemáticas desacopladas.
    - `src/repositories/logistica.repository.ts`: Capa de persistencia y transacciones atómicas.
    - `src/services/logistica.service.ts`: Orquestación y reglas de negocio.
    - `src/controllers/logistica.controller.ts`: Controladores HTTP REST.
    - `src/routes/logistica.routes.ts`: Ruteo `/api/logistica/*`.
- **Persistencia**:
  - PostgreSQL 16 + Prisma ORM.
  - Esquema modelado con prefijo `log_*` (17 entidades) y tablas `test_log_*` (10 entidades).
  - Script de Seed `prisma/seed.ts` con más de 10 registros reales por tabla.

---

## Modelo de Datos

1. `log_transportista`: Chilexpress, Starken, Blue Express, Correos Chile, etc.
2. `log_servicio`: Servicios prioritarios, día siguiente, estándar terrestre.
3. `log_region`: Regiones de Chile (Coquimbo, RM, Biobío, etc.).
4. `log_comuna`: Comunas con y sin cobertura (La Serena, Coquimbo, Santiago, etc.).
5. `log_cobertura`: Vigencia temporal de cobertura por servicio y comuna.
6. `log_tarifa`: Tramos de peso base y costo adicional por kg.
7. `log_direccion`: Domicilios de clientes vinculados a comunas.
8. `log_ot_picking`: Órdenes con estados (`CERRADO`, `PENDIENTE`, `PARCIAL`, `EN_PROCESO`).
9. `log_ot_picking_detalle`: Sets LEGO (Millennium Falcon, AT-AT, Titanic, etc.).
10. `log_guia_despacho`: Guías emitidas con número de seguimiento y costo.
11. `log_bulto`: Medidas de embalaje (largo, alto, ancho, pesos).
12. `log_evento_tracking`: Bitácora *append-only* de cambios de estado.
13. `test_log_inv_mov` (`inv_mov`): Movimientos de inventario de prueba (el despacho ya no escribe aquí: lo confirma la API de Inventario).

---

## Reglas de Negocio Implementadas

1. **Validación de Estado OT**:
   - Solo se emite guía si la OT está en `CERRADO` (todo recolectado) o `PARCIAL` (se despacha lo recolectado e Inventario libera el resto). En otro estado, el frontend bloquea la acción y el backend responde `HTTP 422`.
   - **Un pedido, una guía**: si la OT ya tiene una guía, se responde `HTTP 409`. Si esa guía espera a Inventario, se reintenta esa misma guía.
2. **Validación de Cobertura Vigente**:
   - Se valida que la comuna de destino del cliente posea cobertura activa (`vigente = true`) para el transportista y servicio seleccionado. En caso contrario, se responde `HTTP 422`.
3. **Validación de Dimensiones y Pesos**:
   - El peso real y las tres dimensiones del bulto deben ser estrictamente mayores a cero (`HTTP 400`).
4. **Cálculo de Cubicación Volumétrica**:
   - Peso Volumétrico = $\frac{\text{Largo} \times \text{Alto} \times \text{Ancho}}{\text{Factor Volumétrico}}$ (default 5000 o según transportista).
   - Peso a Cobrar = $\max(\text{Peso Real}, \text{Peso Volumétrico})$.
   - El **empaque sugerido** usa el peso y las medidas de cada set desde el maestro de Inventario (`GET /productos/:id`, guardado 5 minutos). En una OT `PARCIAL` se considera solo lo recolectado. Si Inventario no entrega algún producto, la OT lo informa en `fichas_inventario` y la pantalla avisa que el empaque es estimado.
   - Los IDs de producto son los de Inventario (`inv_producto.id_producto`), no el número de set; el SKU (`10294-1`) es el número de set.
5. **Transaccionalidad y Confirmación de Stock con Inventario**:
   - Antes de crear la guía se consulta la reserva del pedido en Inventario (`GET /reservas`): sin reserva responde `HTTP 422`, si no está `PENDIENTE` responde `HTTP 409` y si Inventario no responde, `HTTP 503`. En esos casos no se crea nada.
   - En una única transacción Prisma `$transaction` se crean la guía (en `Pendiente de stock`), los bultos y el evento inicial en bitácora.
   - Luego se pide a Inventario el egreso (`POST /movimientos/despacho`) con **todas** las líneas de la OT y lo recolectado tal cual (0 si no se encontró). Si confirma, la guía pasa a `Preparado`; si falla, queda en `Error de stock` y se reintenta con `POST /api/logistica/guias/:id/reintentar-stock` (Inventario no descuenta dos veces la misma guía).
   - Mientras la guía está en `Pendiente de stock` o `Error de stock` no se registran eventos de transporte.
6. **Recepción en Muelle con Ingreso en Inventario (HU-06)**:
   - Por línea: `cantidad_danada <= cantidad_recibida <= cantidad_esperada`. Las unidades aptas son `recibida - dañada`.
   - Son obligatorios el empleado receptor, el N° de guía de despacho del proveedor y la bodega de Inventario en cada línea con unidades aptas. El proveedor se toma de la OC.
   - El receptor debe estar activo en RRHH y tener el rol `LOG_RECEPCION` o `LOG_COORDINADOR` (`HTTP 422` si no). El selector solo lista esos empleados y viene preseleccionado con el usuario de la sesión.
   - La misma guía del proveedor se registra una sola vez por OC (`HTTP 409`).
   - Primero Inventario registra el ingreso (`POST /movimientos/recepcion`) de las unidades aptas por producto y bodega; si no responde (`HTTP 503`) o rechaza los datos (`HTTP 422`/`409`), no se guarda nada y se puede volver a confirmar. Luego se guarda el acta. Si todas las unidades llegaron dañadas, se guarda el acta sin llamar a Inventario.

---

## Puesta en Marcha

### 1. Configuración de Conexión a Base de Datos (Neon PostgreSQL)
El proyecto se conecta al servidor compartido de la asignatura en Neon PostgreSQL, aislando todas sus tablas y operaciones en el esquema **`logistica`** (`logistica.*`). Copia `.env.example` a `.env` (el archivo `.env` está en `.gitignore` y no se sube al repositorio):
```env
DATABASE_URL="postgresql://<USUARIO>:<PASSWORD_URL_ENCODED>@<HOST_NEON>:5432/si2_22026?schema=logistica&sslmode=require"
```

### 2. Migrar y Poblar la Base de Datos
**Base nueva o local** (crea las tablas y carga datos de prueba):
```bash
# Ejecutar DDL, generar cliente Prisma y poblar datos iniciales
npm run db:setup
```

**Base que ya tiene datos** (por ejemplo, la compartida en Neon), solo aplicar los cambios de esquema:
```bash
npm run db:ddl        # ejecuta en orden db/ddl/001, 002, ... (idempotentes)
npm run db:generate
```

**Scripts de la integración con RRHH y de la carga histórica, en este orden** (ya aplicados en Neon):

| Orden | Script | Qué hace | Cómo se aplica |
|---|---|---|---|
| 1 | `db/ddl/004_maestros_rrhh_compras.sql` | FK `NOT VALID` de operador y receptor hacia `rrhh.empleado` y de la OC hacia `compras` | `npm run db:ddl` o DBeaver |
| 2 | `db/ddl/005_responsable_evento_tracking.sql` | Columna nullable `log_evento_tracking.id_empleado_responsable` con FK hacia `rrhh.empleado` | `npm run db:ddl` o DBeaver |
| 3 | `db/datos/006_reasigna_ot_operador.sql` | Corrección de datos: reasigna al empleado #23 las OT abiertas del #5 | **Solo a mano en DBeaver**, revisando el `SELECT` antes del `COMMIT`. `db:ddl` no lo ejecuta |
| 4 | `db/datos/007_carga_historica_guias.sql` | Carga histórica del Sprint 4: 120 guías de junio al 15 de octubre de 2026, con sus OT, bultos y 510 eventos (prefijos `OT-HIST-` y `GD-HIST-`). Evidencia en [docs/CARGA_HISTORICA_SPRINT4.md](docs/CARGA_HISTORICA_SPRINT4.md) | **Solo a mano en DBeaver**: revisar el `SELECT` previo y los de verificación antes del `COMMIT` |
| 5 | `db/datos/008_borra_carga_historica.sql` | Deshace el 007: borra las guías `GD-HIST-%` (bultos y eventos en cascada) y las OT `OT-HIST-%`. No toca los datos reales | **Solo a mano en DBeaver, y solo si hay que deshacer la carga**. No se aplicó |
| 6 | `db/datos/009_comunas_chile_coberturas.sql` | Completa las 16 regiones y 346 comunas de Chile (alineadas con Ventas) y agrega coberturas vigentes y tarifas para Chilexpress, Starken y Blue Express, manteniendo sin cobertura las comunas base `Andacollo` y `Paihuano` | Idempotente (`ON CONFLICT` / `WHERE NOT EXISTS`). Ya aplicado en Neon |

Después del 005, `npm run db:generate` actualiza el cliente Prisma (el modelo ya incluye `id_empleado_responsable`).

> ⚠️ `db:setup` y `db:seed` **borran** los datos de las tablas de logística antes de cargar los de prueba. No usarlos contra la base compartida. Antes de migrar Neon, respaldar el esquema: `pg_dump -n logistica`.
>
> Como protección, el seed se detiene si `DATABASE_URL` no apunta a una base local (host `localhost`, `127.0.0.1` o `postgres`, el servicio del `docker-compose.yml`). Para ejecutarlo igual contra otra base hay que pasar `SEED_PERMITIR_REMOTO=1` (por ejemplo, `SEED_PERMITIR_REMOTO=1 npm run db:seed`). Ojo: en `db:setup` la protección actúa en el último paso, así que `db:ddl` ya se habrá ejecutado contra esa base.
>
> El seed no borra ni crea recepciones (`log_recepcion`, `log_recepcion_detalle`): Compras las lee para cambiar el estado de sus OC, así que solo deben crearse desde la aplicación.

### 3. Ejecutar la Aplicación en Modo Desarrollo
Ejecuta simultáneamente el Backend (Express en `:3001`) y el Frontend (Vite en `:5173`):
```bash
npm run dev
```

Abre en tu navegador: **`http://localhost:5173`**

### 4. Ejecutar el Backend en Docker (Para Integración con Otros Módulos)

Si otro módulo (Ventas, Inventario, RRHH) o el equipo docente necesita consumir la API REST de Logística localmente sin instalar dependencias de Node.js:

El contenedor toma `DATABASE_URL` y las variables de Inventario y de RRHH (`AUTH_MODO`, `RRHH_MODO`, `JWT_SECRET`, `JWT_EXPIRES_IN`) del `.env` de la raíz. `docker-compose.yml` no contiene credenciales, y si falta `DATABASE_URL`, `docker compose` se detiene con un aviso.

```bash
# Construir y levantar el backend de Logística en segundo plano
docker compose up --build -d server
# o bien usando el script de npm:
npm run docker:server
```

La API quedará inmediatamente disponible en **`http://localhost:3001`**:
* **Health Check:** `GET http://localhost:3001/api/health`
* **Ver logs:** `npm run docker:server:logs` (o `docker compose logs -f server`)
* **Detener contenedor:** `npm run docker:server:stop` (o `docker compose stop server`)

### 5. Integración con RRHH (inicio de sesión, roles y empleados)

Logística no tiene formulario de usuario y contraseña: **la sesión se inicia en el portal del ERP (RRHH)**, que redirige a Logística con el token en la URL (`#token=<jwt>`). Logística lee el token, lo quita de la URL y lo valida. Los empleados, roles y ausencias se leen del esquema `rrhh` de la BD del curso, solo con `SELECT` (`server/src/integrations/rrhh/`). Logística nunca escribe en `rrhh`.

**Variables** (los valores reales no se suben: van en `.env` y `client/.env`):

| Variable | Archivo | Valor |
|---|---|---|
| `AUTH_MODO` | `.env` | `jwt` (por defecto, incluso si queda vacía): exige `Authorization: Bearer <token>` emitido por RRHH. `simulado`: además acepta cabeceras `x-user-*`, solo explícito para desarrollo y tests. Un valor desconocido impide arrancar |
| `RRHH_MODO` | `.env` | `bd` (por defecto, incluso si queda vacía): lee el esquema `rrhh` real. `simulado`: empleados de prueba en memoria, solo explícito para tests |
| `JWT_SECRET` | `.env` | El mismo secreto con que RRHH firma sus tokens (HS256). Se pide al grupo de RRHH. Con `AUTH_MODO=jwt` (o vacío) y sin secreto, **el servidor no arranca** |
| `JWT_EXPIRES_IN` | `.env` | Duración del token: `8h` por defecto, igual que RRHH |
| `VITE_RRHH_PORTAL_URL` | `client/.env` | URL del portal de RRHH. La usan "Ir al portal", "Volver al portal" y "Cerrar sesión". Vacía = sin enlace |

**Cómo levantar Logística con RRHH:**

1. Copiar `.env.example` a `.env` y `client/.env.example` a `client/.env`, y completar las variables.
2. Para la demo con datos reales: `AUTH_MODO=jwt`, `RRHH_MODO=bd`, el `JWT_SECRET` de RRHH y la URL del portal en `VITE_RRHH_PORTAL_URL`.
3. `npm run dev` y comprobar `GET http://localhost:3001/api/health`: debe responder `rrhh: { "modo": "bd", "ok": true }`.
4. Iniciar sesión en el portal de RRHH y abrir el módulo de Logística desde allí. Abrir Logística directamente muestra "Inicia sesión desde el portal del ERP".

Para desarrollar sin el portal: `AUTH_MODO=simulado` y `RRHH_MODO=simulado`. La pantalla de acceso muestra un bloque "Modo desarrollo" para entrar como usuario de prueba.

**Roles** (la traducción vive solo en `server/src/integrations/rrhh/roles.ts`):

| Rol en `rrhh.rol` | Rol en Logística | Pestañas | Operador de OT | Receptor en muelle |
|---|---|---|---|---|
| `LOG_COORDINADOR` | Coordinador | Emisión, tracking, recepción y analítica | Sí | Sí |
| `LOG_DESPACHO` | Operador de despacho | Emisión y tracking | Sí | No |
| `LOG_RECEPCION` | Operador de recepción | Recepción | No | Sí |
| `Administrador` (global del ERP) | Coordinador | Emisión, tracking, recepción y analítica | No | No |

- Con varios roles gana el de mayor privilegio: coordinador > despacho > recepción. Sin ninguno, `403 "No tienes acceso al módulo de Logística"`.
- Los roles se releen en RRHH en cada petición: un bloqueo o un cambio de rol aplica de inmediato, aunque el token siga vigente.

**Cuentas de prueba en RRHH** (empleados reales; las contraseñas las administra RRHH y no se publican aquí):

| Empleado | Nombre | Rol |
|---|---|---|
| #22 | Maximiliano Pizarro | `LOG_COORDINADOR` |
| #23 | Maximo Sazo | `LOG_DESPACHO` |
| #24 | Nicolas Rojas | `LOG_RECEPCION` |

En `AUTH_MODO=simulado`, esos mismos tres empleados aparecen como usuarios de prueba. Los casos ficticios de los tests usan ids del rango 90001-90010, que no existen en RRHH.

**Trazabilidad hacia RRHH:**

- **Bitácora:** cada evento de tracking guarda el nombre (`usuario_responsable`) y el id (`id_empleado_responsable`) del usuario de la sesión. Nunca se toman del body.
- **Inventario:** el egreso (despacho) se registra a nombre de quien emite o reintenta la guía, y el ingreso (recepción), a nombre del receptor.
- **Operador de OT:** `validarOperador` (en `operadores.service.ts`) exige que esté activo, tenga `LOG_DESPACHO` o `LOG_COORDINADOR` y no tenga una ausencia aprobada o en curso ese día. Es la regla que debe usar la creación de OT.

### 6. Integración con Inventario

Logística consulta y confirma stock en la API REST de Inventario (`server/src/integrations/inventario/`). Se configura en el `.env` de la raíz:

| Variable | Valor |
|---|---|
| `INVENTARIO_API_URL` | URL base con `/api/v1`. Obligatoria en runtime: **si queda vacía no hay fallback a mock** y los endpoints que dependen de Inventario responden `503` |
| `INVENTARIO_API_KEY` | API key del módulo `logistica`, entregada por Inventario (se envía como `Authorization: Bearer`) |
| `INVENTARIO_TIMEOUT_MS` | Espera máxima por llamada (por defecto `8000`) |
| `INVENTARIO_MODO` | Opcional. Solo `simulado` (con `INVENTARIO_API_URL` vacía) activa datos en memoria para pruebas automatizadas |

- Si Inventario corre en tu máquina, la URL es `http://localhost:3000/api/v1` con `npm run dev` y `http://host.docker.internal:3000/api/v1` desde el contenedor.
- Al iniciar, el servidor valida `INVENTARIO_API_URL` (y advierte si falta).
- `GET /api/logistica/integraciones/inventario` muestra el modo y si Inventario responde (`503` si falta configurar o no responde).

### 6b. Integración con Ventas / E-Commerce

Logística consume pedidos pagados de Ventas mediante HTTP REST de solo lectura (`server/src/integrations/ventas/`) y ofrece endpoints de cobertura, cotización y tracking en [`INTEGRACION_VENTAS.md`](INTEGRACION_VENTAS.md).

| Variable | Valor |
|---|---|
| `VENTAS_API_URL` | URL base del backend de Ventas (`http://localhost:5000`). Obligatoria en runtime: **si queda vacía no hay fallback a mock** y responde `503` |
| `VENTAS_API_KEY` | Clave de servicio entregada por Ventas (`Authorization: Bearer`) |
| `VENTAS_TIMEOUT_MS` | Espera máxima por llamada (por defecto `8000`) |
| `VENTAS_SYNC_INTERVALO_MS` | Intervalo de sincronización automática en servidor (ms). Por defecto `0` (desactivado para no crear OTs en Neon durante desarrollo); usar p. ej. `30000` en la demo |
| `VENTAS_SOLO_OTS_REALES` | `false` por defecto (lista todas las OTs pendientes en `log_ot_picking`). `true` restringe Emisión a OTs importadas desde Ventas (`OT-V-*`) |
| `VENTAS_MODO` | Opcional. Solo `simulado` (con `VENTAS_API_URL` vacía) activa pedidos en memoria para pruebas automatizadas |

### Integración con CRM (tracking)

El CRM muestra a sus ejecutivos el tracking de las guías de cada cliente. Como `GET /api/logistica/tracking` exige el login de personas, el CRM lee una ruta aparte, de solo lectura, con el mismo formato y los mismos filtros (`busqueda`, `estado`, `transportista`, `fecha`), autenticada con clave de servicio:

```http
GET /api/modulos/crm/tracking?busqueda=GD-52341
X-Caller-Module: crm
X-Module-API-Key: <CLAVE_PRIVADA_DEL_CRM>
```

- La clave se configura en `MODULE_API_KEYS` (`{"crm":"<clave>"}`, de 64 o más caracteres; `openssl rand -hex 32`). Es la convención que documentó RRHH para las llamadas entre módulos.
- Sin `MODULE_API_KEYS` responde `503`; sin cabeceras o con clave incorrecta, `401`; con la clave de otro módulo, `403`. Las cabeceras de módulo no abren ninguna ruta de `/api/logistica`.
- Del lado del CRM: `LOGISTICA_API_URL=http://logistica-server:3001/api/modulos/crm` (compose central) y las dos cabeceras en su adaptador. Detalle en [`docs/integracion-crm.md`](docs/integracion-crm.md).

---

## Endpoints de la API REST (`/api/logistica`)

### Maestros de RRHH y Compras

Operador de la OT, receptor en muelle, OC y proveedor usan los maestros reales, no tablas de prueba:

- **Empleados:** `rrhh.empleado`. Inventario tiene FK de `inv_movimiento.id_empleado` hacia esa tabla: un id que no exista allí recibe 400 al despachar o recibir.
- **Órdenes de compra:** `compras.compras_oc` y `compras.compras_detalle`. Solo se reciben OC `EMITIDA` o `CON_PROBLEMAS`, con productos de la OC (la misma regla que aplica Inventario).

Logística solo lee esos esquemas (`SELECT` con `Prisma.sql`) y nunca escribe en ellos: el estado de la OC lo mantiene Compras. Las lecturas de `rrhh` pasan todas por el adaptador `server/src/integrations/rrhh/`, que respeta `RRHH_MODO`. `db/ddl/004_maestros_rrhh_compras.sql` crea las FK `NOT VALID` hacia esos maestros, y `db/datos/006_reasigna_ot_operador.sql` dejó las OT abiertas a cargo del empleado #23 (ver el orden de los scripts en la Puesta en Marcha). Las tablas `test_log_rrhh_*` y `test_log_compras_*` quedan en la BD, pero el código ya no las usa.

### Preparación de integración con Postventa

Una guía con estado `Entrega Fallida` puede generar una incidencia local mediante
`POST /api/logistica/tracking/:id_guia/derivar-postventa`. La respuesta contiene
`incidencia` con su `id`, `guia_id`, `evento_tracking_id`, `descripcion` e
`id_caso_postventa` (inicialmente `null`), más `payload`, el JSON acordado para
`POST /postventa/integraciones/logistica/incidencias`. Este incluye `id_incidencia`,
`id_evento_tracking`, `id_guia`, `numero_seguimiento`, `tipo`, `motivo`,
`fecha_evento`, `fecha_incidencia`, `id_pedido` y `lineas_despachadas`.
Cada línea despachada lleva `id_linea_ot`, `id_producto`, `sku` y
`cantidad_despachada` (`cant_recolectada`); se omiten las de cantidad cero y
se mantienen separadas las líneas con el mismo producto. `id_linea_ot` es
propio de Logística, no el identificador de línea de Ventas. Repetir la
solicitud para el mismo evento devuelve la misma incidencia. Después de que Postventa cree o encuentre
un caso, `POST /api/logistica/incidencias/:id/caso-postventa` con
`{"id_caso_postventa": 123}` guarda el vínculo; repetir el mismo ID es seguro y
uno diferente responde 409. Aplicar `npm run db:ddl` y `npm run db:generate`
antes de usar estos endpoints con PostgreSQL.

La derivación es manual desde el primer intento fallido. El JSON se puede
consultar y copiar desde Tracking para pruebas ficticias. Estos endpoints
preparan la incidencia y el vínculo local; aún no envían una solicitud HTTP a
Postventa ni generan una orden de retiro o re-despacho. La URL y autenticación
entre servicios siguen pendientes de acuerdo entre equipos.

Todas las rutas de `/api/logistica` exigen un usuario identificado: un token de RRHH o, solo con `AUTH_MODO=simulado`, la cabecera `x-user-id`. Sin identificación responden `401`.

| Método | Endpoint | Descripción |
|---|---|---|
| `GET` | `/api/auth/config` | Público. Modo de autenticación (`jwt` o `simulado`) y si el servidor acepta tokens. En simulado, también los usuarios de prueba |
| `GET` | `/api/auth/me` | Usuario de la sesión, releído en RRHH |
| `POST` | `/api/auth/login` | Solo `AUTH_MODO=simulado`, para pruebas. En `jwt` responde `404`: el login se hace en el portal de RRHH |
| `GET` | `/api/logistica/pedidos-pendientes` | Lista órdenes de trabajo y estado de picking |
| `GET` | `/api/logistica/ots/:id` | Detalle de OT, productos, empaque sugerido y dirección |
| `GET` | `/api/logistica/transportistas` | Transportistas y servicios activos |
| `POST` | `/api/logistica/cotizar` | Cotización y validación de cobertura en vivo |
| `POST` | `/api/logistica/guias` | Emisión de Guía de Despacho y confirmación del egreso con Inventario |
| `POST` | `/api/logistica/guias/:id/reintentar-stock` | Reintenta la confirmación de stock de una guía en `Pendiente de stock` o `Error de stock` |
| `GET` | `/api/logistica/tracking` | Consulta con filtros (`busqueda`, `estado`, `transportista`, `fecha`) |
| `POST` | `/api/logistica/tracking/:id_guia/evento` | Inserción en bitácora append-only y actualización de estado. El responsable es el usuario de la sesión |
| `GET` | `/api/logistica/compras-pendientes` | OC de Compras que admiten recepción en muelle (`EMITIDA` o `CON_PROBLEMAS`) |
| `POST` | `/api/logistica/recepciones` | Registro de recepción en muelle e ingreso de las unidades aptas en Inventario |
| `GET` | `/api/logistica/recepciones` | Historial de actas de recepción |
| `GET` | `/api/logistica/receptores` | Empleados activos con `LOG_RECEPCION` o `LOG_COORDINADOR`, para el selector de receptor en muelle |
| `GET` | `/api/logistica/operadores?disponibles=true` | Operadores de OT (`LOG_DESPACHO` o `LOG_COORDINADOR`). Con `disponibles=true` excluye a los ausentes hoy |
| `GET` | `/api/logistica/empleados` | Todos los empleados activos de `rrhh.empleado` (primero los de Logística) |
| `GET` | `/api/logistica/bodegas` | Bodegas de Inventario donde ingresa la mercadería |
| `GET` | `/api/logistica/integraciones/inventario` | Modo del cliente de Inventario (real o simulado) y si responde |
| `GET` | `/api/logistica/integraciones/ventas` | Modo del cliente de Ventas (real o simulado) y si responde |
| `POST` | `/api/logistica/integraciones/ventas/sincronizar` | Importa por API REST pedidos pagados de Ventas como OTs idempotentes (`EMITIR_GUIA`) |
| `GET` | `/api/logistica/ventas/comunas` | Público (Ventas). Catálogo de comunas y regiones (solo lectura) |
| `GET` | `/api/logistica/ventas/cobertura` | Público (Ventas). Cobertura vigente y servicios por comuna (`?comuna=...`, solo lectura) |
| `POST` | `/api/logistica/ventas/cotizar-envio` | Público (Ventas). Cotización de opciones de envío y tarifas para checkout (solo lectura) |
| `GET` | `/api/logistica/ventas/tracking/:criterio` | Público (Ventas). Seguimiento de envío por `id_pedido`, guía, OT o `num_seguimiento` (solo lectura) |
| `GET` | `/api/logistica/kpis` | KPIs operativos y gerenciales del módulo (`?desde=&hasta=&transportista_id=&incluir_historicas=`, solo `COORDINADOR_LOGISTICA`) |
| `GET` | `/api/modulos/crm/tracking` | Tracking para el CRM. Clave de servicio (`X-Caller-Module: crm` + `X-Module-API-Key`), no login de personas |
| `GET` | `/api/health` | Público. Estado del servicio, conexión a BD y estado de RRHH (`rrhh: { modo, ok }`, con un tope de 3 s) |

---

### 7. Analítica, KPIs y Power BI (Sprint 4)

- **Vistas SQL para Power BI:** `db/ddl/006_vistas_kpis_powerbi.sql` crea de forma idempotente 5 vistas de solo lectura dentro del esquema `logistica` (`v_kpi_despachos`, `v_kpi_picking`, `v_kpi_recepciones`, `v_kpi_recepciones_detalle` y `v_kpi_resumen_mensual`). Se aplican con `npm run db:ddl`.
- **Proyecto Power BI listo para abrir (`.pbip`):** `powerbi/LesGo_Logistica_KPIs.pbip` contiene el modelo semántico TMDL conectado a Neon (sin credenciales guardadas), tabla `Dim_Calendario`, 4 relaciones activas, 22 medidas DAX en `_Medidas` y 3 páginas PBIR prediseñadas con la paleta LesGo.
- **Tablero web en el ERP:** la pestaña **Analítica y KPIs** (visible únicamente para `COORDINADOR_LOGISTICA`, permiso `VER_ANALITICA`) consume `GET /api/logistica/kpis`, permite filtrar por fecha, courier y carga histórica, exportar CSV e incrustar un informe publicado de Power BI (`VITE_POWERBI_EMBED_URL` en `client/.env` o desde la interfaz).
- **Guía de uso y publicación en Power BI Desktop:** ver [`docs/GUIA_POWER_BI.md`](docs/GUIA_POWER_BI.md).
