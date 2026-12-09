# Integración Logística ↔ Recursos Humanos (Sprints 3 y 4)

Especificación para implementar la integración del módulo de Logística (`ElMatsiii/ERP-Logistica`) con el módulo de RRHH (`Pabluntt/Lesgo-RRHH`). Está escrita para trabajarla por fases con Claude Code. **Lee el documento completo antes de cambiar código y ejecuta una fase a la vez.**

---

## 1. Qué dice el documento de interacciones (sección Logística → RRHH)

**RRHH entrega a Logística (output de RRHH):**

| Dato | Tabla real en RRHH | Uso en Logística |
|---|---|---|
| Maestro de empleados activos | `rrhh.empleado` (`id_empleado`, `rut`, `nombre`, `apellido`, `email`, `estado`) | Operadores de picking, receptores en muelle, responsables de eventos |
| Usuarios y credenciales | `rrhh.usuario` (`id_empleado`, `password_hash`, `estado`) | Login |
| Roles RBAC | `rrhh.rol` + `rrhh.empleado_rol` | Permisos dentro de Logística |
| Turnos y disponibilidad | `rrhh.solicitud_ausencia`, `rrhh.contrato.jornada` | No asignar una OT a un operador ausente |

**Logística entrega a RRHH (input de RRHH):**

| Dato | Tabla en Logística |
|---|---|
| Operador asignado a cada OT | `log_ot_picking.id_operador`, `nombre_operador` |
| Empleado receptor en muelle | `log_recepcion.id_empleado_receptor` |
| Responsable de cada evento de bitácora | `log_evento_tracking` (hoy solo texto en `usuario_responsable`) |
| Ejecutor de egresos e ingresos | `test_log_inv_mov.id_usuario` |

**Correcciones al documento que hay que conversar con RRHH:**
- `rrhh.empleado` **no tiene columna `cargo`**. El cargo sale de `contrato` → `contrato_cargo` → `cargo`.
- El documento pide los roles `'Administrador'`, `'Coordinador'` y `'Operador'`. Proponemos roles con prefijo del módulo (sección 4), como ya hicieron CRM y Compras.

---

## 2. Estado actual de los dos repositorios

**Logística (este repo):**
- La autenticación es simulada: `server/src/services/auth.service.ts` tiene 3 usuarios en memoria (`USUARIOS_LOGISTICA`) y `server/src/middleware/auth.middleware.ts` identifica al usuario con las cabeceras `x-user-id`, `x-user-role` y `x-user-username`.
- **Si no llega ninguna cabecera, el middleware asigna al Coordinador.** Cualquiera puede emitir guías sin identificarse. Esto se elimina en esta integración.
- Los roles y permisos (`ROLES_CONFIG`) ya existen y funcionan: `COORDINADOR_LOGISTICA`, `OPERADOR_DESPACHO` y `OPERADOR_RECEPCION`, con `requerirPermiso(...)` en las rutas. **Se conservan**; solo cambia de dónde sale el usuario.
- Las tablas `test_log_rrhh_empleado`, `test_log_rrhh_rol` y `test_log_rrhh_usuario` tienen una estructura **distinta** a la real (`username`, `id_usuario` e `id_rol` directo en usuario; la real usa `id_empleado` como PK de usuario, el email de `empleado` como login y roles N:M).
- **Actualización (PR #11, integración con Inventario, ya en `master`):** el operador de la OT y el receptor en muelle ya se leen de `rrhh.empleado`, y las OC de `compras.compras_oc`, con SQL de solo lectura en `logistica.repository.ts` (`getEmpleados`, `existeEmpleado`, consultas de OC). Se quitaron de Prisma los modelos `test_log_rrhh_*` y `test_log_compras_*`: esas tablas quedan en la BD pero el código no las usa. El script `db/ddl/004_maestros_rrhh_compras.sql` agrega FK desde `logistica` hacia `rrhh.empleado` y `compras.compras_oc`, y asigna las OT abiertas al empleado real **#5 (Constanza Vergara)**. Los IDs de prueba **301–310** (empleados) y **8001–8010** (OC) ya no existen en los maestros reales: no deben usarse en código, tests de integración ni demos.
- `usuario_responsable` se rellena con el texto fijo `'M. Pizarro'` cuando no viene (`logistica.service.ts` y `logistica.repository.ts`).
- El cliente (`client/src/api/logisticaApi.ts`) envía las cabeceras `x-user-*` y tiene un selector de usuario.
- Patrón a copiar: `server/src/integrations/inventario/` (cliente real + cliente simulado elegido por variable de entorno, errores tipados y tests).

**RRHH (`Pabluntt/Lesgo-RRHH`):**
- Backend NestJS. `POST /auth/login` recibe `{ username, password }`: si el usuario contiene `@`, valida contra `rrhh.usuario` + `rrhh.empleado.email` con **bcryptjs**; si no, usa un admin de prueba en memoria (`admin` / `admin123`, `source: 'demo'`).
- Emite un **JWT HS256** firmado con `JWT_SECRET`, válido por **8 horas**, con el payload `{ sub, username, role, employeeId, source }`.
- `role` es **un solo rol**: el primero por `id_rol` (`roleSubquery` en `hr.repository.ts`). Si un empleado tiene varios roles, el token no los trae todos.
- Al verificar un token `source: 'db'`, RRHH vuelve a leer la cuenta para reflejar bloqueos o cambios de rol.
- El portal de RRHH redirige a Logística (`VITE_MODULE_LOGISTICA_URL`, por defecto `http://localhost:5178`) **sin pasar el token**. Como `localStorage` es por origen, Logística no puede leerlo.
- Roles sembrados: `Administrador`, `Jefe RRHH`, `Coordinador`, `Analista`, `Asistente`, entre otros.

---

## 3. Decisiones de diseño

1. **Lectura directa y de solo lectura del esquema `rrhh`.** RRHH vive en la misma BD del curso, así que Logística lee `rrhh.*` con `prisma.$queryRaw` (solo `SELECT`). No depende de que el backend de RRHH esté levantado durante la demo.
2. **Login propio en Logística, con tokens compatibles con RRHH.** `POST /api/auth/login` valida email y contraseña contra `rrhh.usuario` con bcryptjs, igual que RRHH, y emite un JWT con **el mismo formato y el mismo secreto** que RRHH. Así:
   - funciona aunque el backend de RRHH no esté corriendo;
   - un token emitido por el portal de RRHH también sirve en Logística (inicio de sesión único) cuando RRHH pase el token en la redirección.
3. **Los roles se releen de la BD en cada petición**, como hace RRHH. El rol del token es solo informativo: un bloqueo o un cambio de rol aplica de inmediato y no importa la limitación de "un solo rol" del token de RRHH.
4. **Logística no escribe en `rrhh`.** Ni siquiera `ultimo_login` o `intentos_fallidos`: eso es de RRHH.
5. **Claves foráneas hacia `rrhh`: las define `db/ddl/004` (PR #11).** El equipo decidió agregar FK desde `log_ot_picking.id_operador` y `log_recepcion.id_empleado_receptor` hacia `rrhh.empleado`. Igual se valida en el servicio (existe y está activo) antes de escribir, para devolver un mensaje claro en vez de un error de FK. Toda columna nueva que guarde un `id_empleado` debe seguir el mismo criterio que `004`.
6. **Modo simulado para desarrollo y tests**, como en Inventario: `RRHH_MODO=simulado` usa las tablas `test_log_rrhh_*` (o datos en memoria) y no toca el esquema `rrhh`.

---

## 4. Roles de Logística en RRHH

Los crea RRHH en `rrhh.rol`, con el nombre y el método que prefieran, y los asigna en `rrhh.empleado_rol`. Logística los traduce a sus roles internos.

**Los nombres de la tabla son una propuesta: RRHH puede usar otros.** Por eso la traducción debe vivir en **un solo lugar** (`server/src/integrations/rrhh/roles.ts`), de modo que cambiar un nombre sea editar una línea, sin tocar el resto del código. Cuando RRHH cree los roles, se ajusta ese archivo con los nombres reales.

| Rol en `rrhh.rol` | Rol interno de Logística | Pestañas |
|---|---|---|
| `LOG_COORDINADOR` | `COORDINADOR_LOGISTICA` | emisión, tracking, recepción |
| `LOG_DESPACHO` | `OPERADOR_DESPACHO` | emisión, tracking |
| `LOG_RECEPCION` | `OPERADOR_RECEPCION` | recepción |
| `Administrador` (global del ERP) | `COORDINADOR_LOGISTICA` | todas |

- Si un empleado tiene varios roles de Logística, se usa el de mayor privilegio: COORDINADOR > DESPACHO > RECEPCION.
- Un empleado sin ninguno de estos roles recibe **403: "No tienes acceso al módulo de Logística"**.

---

## 5. Reglas obligatorias (no negociables)

- **Nunca** agregar `"rrhh"` a `schemas` en `prisma/schema.prisma` ni crear modelos Prisma para tablas de `rrhh`. Un `prisma db push` o `migrate` podría alterar o borrar tablas de otro grupo, y **la BD no tiene respaldo**.
- Contra `rrhh.*` solo se permite `SELECT`, con consultas parametrizadas (`$queryRaw` con template tags; **nunca** `$queryRawUnsafe` con concatenación).
- No subir `.env` ni secretos. Las variables nuevas van en `.env.example` sin valores reales.
- No devolver `password_hash` en ninguna respuesta ni log.
- Todo cambio de esquema en `logistica` debe ser aditivo (columnas nuevas *nullable*). No borrar columnas usadas por otros módulos: Ventas, Postventa, Finanzas y CRM leen `log_evento_tracking`, `log_guia_despacho` y `log_incidencia`.
- Mantener verde la suite actual (`npm test`) en cada fase. El script `test` del `package.json` de la raíz lista cada archivo de test de forma explícita: todo archivo de test nuevo debe agregarse ahí.
- **No ejecutar** `npm run db:setup`, `db:ddl`, `db:seed`, `db:migrate` ni `db:push:local` sin confirmación explícita: todos modifican la BD compartida. `npm run db:generate` sí es seguro (solo genera código local).

---

## 6. Variables de entorno nuevas (`.env.example`)

```env
# --- Integración con RRHH (repo Pabluntt/Lesgo-RRHH) ---
# bd = lee el esquema rrhh de la BD del curso | simulado = usa test_log_rrhh_* (sin tocar rrhh)
RRHH_MODO=simulado
# Mismo secreto que usa el backend de RRHH (acordarlo con el grupo). Vacío = el servidor no arranca en modo jwt.
JWT_SECRET=
JWT_EXPIRES_IN=8h
# jwt = exige Authorization: Bearer | simulado = acepta cabeceras x-user-* (solo desarrollo y tests)
AUTH_MODO=simulado
# URL del portal de RRHH, para el botón "Volver al portal"
RRHH_PORTAL_URL=http://localhost:5173
```

En producción o para la demo: `RRHH_MODO=bd` y `AUTH_MODO=jwt`. Si `AUTH_MODO=jwt` y `JWT_SECRET` está vacío, el servidor debe negarse a arrancar con un mensaje claro.

---

## 7. Fases de implementación

### Fase 0 — Verificar la BD (sin código) · ✅ HECHA

**Resultado de la verificación:** el esquema `rrhh` existe en la BD del curso con 13 tablas (`auditoria`, `cargo`, `contrato`, `contrato_cargo`, `departamento`, `documento`, `empleado`, `empleado_rol`, `hora_extra`, `rol`, `solicitud_ausencia`, `tipo_ausencia`, `usuario`). Hay 15 roles (entre ellos `Administrador` y `CRM_ADMIN`, `CRM_EJECUTIVO` y `CRM_ANALISTA`), pero todavía **no hay roles de Logística ni cuentas para el equipo**: se los pedimos a RRHH. Mientras tanto, todo se desarrolla en `RRHH_MODO=simulado`.

Consultas usadas, por si hay que repetirlas:

Ejecutar en DBeaver contra la BD del curso y anotar los resultados en el PR:

```sql
SELECT table_name FROM information_schema.tables WHERE table_schema = 'rrhh' ORDER BY 1;
SELECT id_rol, nombre FROM rrhh.rol ORDER BY 1;
SELECT e.id_empleado, e.email, e.estado, u.estado AS estado_usuario
FROM rrhh.empleado e LEFT JOIN rrhh.usuario u USING (id_empleado) ORDER BY 1;
```

Si el esquema `rrhh` no existe en la BD del curso, la integración sigue en `RRHH_MODO=simulado` y se avisa al grupo de RRHH.

### Fase 1 — Adaptador de RRHH (`server/src/integrations/rrhh/`)

Copiar la estructura de `integrations/inventario/`:

- `tipos.ts` con:
  ```ts
  interface CuentaRrhh {
    id_empleado: number; rut: string; nombre: string; apellido: string; email: string;
    estado_empleado: 'activo' | 'inactivo';
    estado_usuario: 'activo' | 'inactivo' | 'bloqueado';
    password_hash: string; // nunca sale del servidor
    roles: string[];
  }
  interface EmpleadoRrhh { id_empleado: number; rut: string; nombre: string; apellido: string; email: string | null; estado: string; roles: string[]; cargo: string | null; }
  interface ClienteRrhh {
    readonly modo: 'bd' | 'simulado';
    verificarConexion(): Promise<{ modo: string; ok: boolean; error?: string }>;
    buscarCuentaPorEmail(email: string): Promise<CuentaRrhh | null>;
    buscarCuentaPorId(idEmpleado: number): Promise<CuentaRrhh | null>;
    obtenerEmpleado(idEmpleado: number): Promise<EmpleadoRrhh | null>;
    listarEmpleados(filtro?: { rol?: string; soloActivos?: boolean }): Promise<EmpleadoRrhh[]>;
    estaAusente(idEmpleado: number, fecha: Date): Promise<boolean>;
  }
  ```
- `cliente-bd.ts`: implementación con `prisma.$queryRaw` sobre `rrhh.*`. Consultas de referencia:
  ```sql
  -- Cuenta por email, con todos sus roles
  SELECT e.id_empleado, e.rut, e.nombre, e.apellido, e.email,
         e.estado AS estado_empleado, u.estado AS estado_usuario, u.password_hash,
         COALESCE(array_agg(r.nombre ORDER BY r.id_rol) FILTER (WHERE r.nombre IS NOT NULL), '{}') AS roles
  FROM rrhh.usuario u
  JOIN rrhh.empleado e USING (id_empleado)
  LEFT JOIN rrhh.empleado_rol er ON er.id_empleado = e.id_empleado
  LEFT JOIN rrhh.rol r ON r.id_rol = er.id_rol
  WHERE lower(e.email) = lower(${email})
  GROUP BY e.id_empleado, u.id_empleado;

  -- Ausencia vigente en una fecha
  SELECT EXISTS (
    SELECT 1 FROM rrhh.solicitud_ausencia
    WHERE id_empleado = ${id} AND estado IN ('aprobada', 'en_curso')
      AND ${fecha}::date BETWEEN fecha_inicio AND fecha_fin
  ) AS ausente;

  -- Cargo vigente (opcional)
  SELECT c.nombre FROM rrhh.contrato ct
  JOIN rrhh.contrato_cargo cc USING (id_contrato)
  JOIN rrhh.cargo c USING (id_cargo)
  WHERE ct.id_empleado = ${id} AND ct.estado = 'activo'
  ORDER BY ct.fecha_inicio DESC LIMIT 1;
  ```
- `cliente-simulado.ts`: lee `test_log_rrhh_*` (o datos en memoria) y devuelve la misma forma. Debe incluir al menos un empleado por rol, uno bloqueado, uno sin roles de Logística y uno con ausencia vigente, para poder probar todos los casos.
- `roles.ts`: la tabla de traducción de la sección 4 (`rolLogisticaDesde(roles: string[]): RolLogistica | null`).
- `index.ts`: elige el cliente según `RRHH_MODO`.
- `/api/health` agrega `rrhh: { modo, ok }`.

**Criterio de aceptación:** tests del adaptador simulado y de la traducción de roles; `GET /api/health` muestra el estado de RRHH.

### Fase 2 — Autenticación con JWT (backend)

- Dependencias: `jsonwebtoken`, `bcryptjs` (+ `@types/jsonwebtoken`, `@types/bcryptjs`).
- `POST /api/auth/login` con `{ email, password }`:
  1. `buscarCuentaPorEmail`. Si no existe o `bcrypt.compare` falla → **401** "Usuario o contraseña incorrectos" (mismo mensaje en ambos casos).
  2. `estado_usuario !== 'activo'` o `estado_empleado !== 'activo'` → **401** "La cuenta no está activa".
  3. `rolLogisticaDesde(roles)` es `null` → **403** "No tienes acceso al módulo de Logística".
  4. Firmar el JWT con HS256, `JWT_SECRET` y `JWT_EXPIRES_IN`, con el **mismo payload que RRHH**: `{ sub: id_empleado, username: email, role: <primer rol de RRHH>, employeeId: id_empleado, source: 'db' }`.
  5. Responder `{ accessToken, usuario }`, donde `usuario` es un `UsuarioLogistica` sin datos sensibles.
- Nuevo middleware `autenticar` (reemplaza a `identificarUsuario` cuando `AUTH_MODO=jwt`):
  1. Exigir `Authorization: Bearer <token>`; si falta → **401**.
  2. Verificar firma y expiración; si falla → **401** "Sesión inválida o expirada".
  3. `source === 'demo'` (admin en memoria de RRHH) → **401**: no es un empleado real.
  4. `buscarCuentaPorId(payload.sub)` y repetir las validaciones 2 y 3 del login, para reflejar bloqueos o cambios de rol al instante.
  5. Construir `req.usuario` (`UsuarioLogistica`) con los datos reales del empleado y los permisos de `ROLES_CONFIG`.
- `requerirPermiso` y `requerirRol` no cambian.
- `GET /api/auth/me` devuelve `req.usuario`.
- **Eliminar el usuario por defecto.** En `AUTH_MODO=simulado` se mantienen las cabeceras `x-user-*` solo para desarrollo y tests, y una petición sin identificación también recibe **401**.
- `USUARIOS_LOGISTICA` deja de usarse en `AUTH_MODO=jwt`.

**Criterio de aceptación:** tests de login (correcto, contraseña incorrecta, usuario bloqueado, empleado inactivo, sin rol de Logística), de token (ausente, mal firmado, expirado, `source: 'demo'`) y de permisos (Recepción no puede emitir guías → 403). La suite existente pasa: actualizar los tests que dependían del Coordinador por defecto para que envíen identificación explícita.

### Fase 3 — Frontend

- Pantalla de login (email y contraseña) en `client/`, con el estilo LesGo actual.
- `AuthContext`: guarda el token, expone `usuario`, `login` y `logout`, y al cargar valida la sesión con `GET /api/auth/me`.
- `logisticaApi.ts`: enviar `Authorization: Bearer <token>` y **eliminar** las cabeceras `x-user-*` en modo jwt. Ante un 401 → cerrar sesión y volver al login. Ante un 403 → mostrar el mensaje del servidor.
- **Inicio de sesión único desde el portal de RRHH:** al cargar la app, si la URL trae `#token=<jwt>`, guardarlo, borrar el fragmento con `history.replaceState` y validarlo con `/api/auth/me`. Requiere el cambio en RRHH descrito en la sección 8.
- Quitar el selector de usuarios (dejarlo solo en `AUTH_MODO=simulado`, si se quiere conservar para la demo de roles).
- Navbar: nombre real, rol y botón "Cerrar sesión"; enlace "Volver al portal" a `RRHH_PORTAL_URL`.
- Mostrar solo las pestañas de `pestañas_permitidas`.
- Puerto del cliente: el portal de RRHH espera Logística en `http://localhost:5178`. Configurar Vite en ese puerto o pedir a RRHH que ajuste `VITE_MODULE_LOGISTICA_URL`. Actualizar `CLIENT_URL` (CORS) en consecuencia.

**Criterio de aceptación:** login, logout, sesión expirada y acceso por rol funcionando en el navegador; ninguna petición sale con cabeceras `x-user-*` en modo jwt.

### Fase 4 — Trazabilidad hacia RRHH (lo que Logística entrega)

1. **`log_evento_tracking`:** agregar `id_empleado_responsable Int?` (aditivo y *nullable* para los eventos antiguos). Al registrar un evento, guardar `req.usuario.id_empleado` y el nombre real en `usuario_responsable`. **Eliminar todos los `'M. Pizarro'` fijos** del servicio y del repositorio.
2. **`log_recepcion.id_empleado_receptor`:** hoy (PR #11) viene del body, elegido en un selector y validado contra `rrhh.empleado`. Propuesta: tomarlo de `req.usuario.id_empleado`, como pide Inventario ("el id_empleado sale del token de RRHH"). **Confirmar con el equipo antes de cambiarlo**, porque quita el selector de la pantalla de recepción.
3. **`test_log_inv_mov.id_usuario`:** guardar `req.usuario.id_empleado` en cada egreso o ingreso.
4. **`log_ot_picking.id_operador`:** al asignar o crear una OT, validar que el operador cumpla lo siguiente. Reutilizar lo que ya existe (el adaptador `integrations/rrhh/` y `existeEmpleado` del repositorio) en vez de escribir una tercera consulta a `rrhh.empleado`:
   - existe y está activo → si no, **422**;
   - tiene rol `LOG_DESPACHO` o `LOG_COORDINADOR` → si no, **422**;
   - no tiene una ausencia aprobada o en curso hoy (`estaAusente`) → si no, **422** "El operador tiene una ausencia registrada en RRHH".

   `nombre_operador` se toma de RRHH (`nombre + ' ' + apellido`).
5. **Endpoint de apoyo:** `GET /api/logistica/operadores?disponibles=true` lista los operadores con rol de despacho sin ausencia hoy, para poblar los selectores del frontend.
6. **~~Relaciones Prisma con `test_log_rrhh_empleado`~~ · ✅ HECHO en PR #11:** se quitaron las relaciones y `db/ddl/004` reasigna los datos existentes al empleado real #5.
7. **IDs simulados:** `USUARIOS_LOGISTICA` (`auth.service.ts`) y el cliente simulado de RRHH usan los IDs 301, 304 y 305, que ya no existen en `rrhh.empleado`. En modo simulado, cualquier escritura con esos IDs fallará por las FK o será rechazada por Inventario. Alinearlos (por ejemplo, que el coordinador simulado sea el empleado real #5) sin romper los tests unitarios, que no usan la BD.

**Criterio de aceptación:** tests de la validación del operador (inexistente, inactivo, sin rol, ausente, válido); los eventos nuevos guardan `id_empleado_responsable`; no quedan textos de usuario fijos en el código.

### Fase 5 — Documentación y entrega

- Actualizar el README: flujo de login, variables nuevas, tabla de roles y modos.
- Actualizar la sección Logística ↔ RRHH del documento de interacciones con los nombres reales de columnas y roles.
- Dejar listas las consultas de evidencia para el informe (Fase 0 y un login real).

---

## 8. Acuerdos pendientes con el grupo de RRHH

| # | Tema | Propuesta de Logística |
|---|---|---|
| 1 | Secreto JWT | Compartir `JWT_SECRET` (HS256, 8 h) para que los tokens sirvan en ambos módulos. Si no se comparte, Logística emite sus propios tokens igual, leyendo `rrhh.*`. |
| 2 | Roles de Logística | Que RRHH cree tres roles para Logística (coordinador, despacho y recepción) con los nombres que prefieran, y que nos confirmen los nombres exactos. |
| 3 | Cuentas de prueba | Que RRHH cree empleados y usuarios para los 6 integrantes (y operadores de demo) con email y contraseña. |
| 4 | Token en la redirección | En `frontend/src/App.tsx`, al abrir otro módulo: `window.location.assign(\`${destination}#token=${encodeURIComponent(token)}\`)`. |
| 5 | Varios roles por empleado | El token de RRHH trae un solo rol. Logística no depende de eso porque relee los roles en la BD, pero conviene que RRHH agregue `roles[]` al payload, como pidió Compras. |
| 6 | Documento de interacciones | Corregir `rrhh.empleado.cargo` (no existe; sale de `contrato_cargo`) y reemplazar los roles `'Coordinador'`/`'Operador'` por `LOG_*`. |
| 7 | Permiso de lectura | Confirmar que Logística puede leer `rrhh.empleado`, `usuario`, `rol`, `empleado_rol`, `solicitud_ausencia`, `contrato`, `contrato_cargo` y `cargo` (solo `SELECT`). |
| 8 | Claves foráneas | Proponer FK de `logistica` hacia `rrhh.empleado(id_empleado)` solo si RRHH garantiza que no recreará esa tabla. Mientras tanto, validación en el servicio. |

---

## 9. Tareas sugeridas para Jira

| Sprint | Tarea |
|---|---|
| 3 | Adaptador RRHH (cliente BD, simulado, roles) y estado en `/api/health` |
| 3 | `POST /api/auth/login` contra `rrhh.usuario` con bcrypt y JWT compatible con RRHH (ELT-55) |
| 3 | Middleware `autenticar`, relectura de cuenta y eliminación del usuario por defecto (ELT-56) |
| 3 | Pantalla de login, `AuthContext` con Bearer e inicio de sesión desde el portal RRHH |
| 3 | Responsable real en bitácora, recepción e `inv_mov` (`id_empleado_responsable`) |
| 3 | Validación de operador activo, con rol y sin ausencia al asignar OT |
| 3 | Script de mapeo de IDs de prueba a IDs reales de RRHH (junto con ELT-71) |
| 4 | Vista SQL de productividad por operador (OT cerradas, tiempo de preparación) para Power BI |
