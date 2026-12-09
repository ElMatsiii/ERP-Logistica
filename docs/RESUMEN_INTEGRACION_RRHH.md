# Pruebas de integración cruzada: Logística ↔ RRHH (Sprint 4)

**Módulo:** Logística y Transporte (Grupo 6) · **Fecha de las pruebas:** 09-12-2026 · **Entorno:** BD del curso en Neon, `AUTH_MODO=jwt`, `RRHH_MODO=bd` y el secreto JWT compartido con RRHH. Los secretos no se incluyen en este documento.

## Qué se integró

- **Inicio de sesión único:** el login se hace en el portal de RRHH, que redirige a Logística con el token (`#token=<jwt>`). Logística valida el token (HS256, mismo secreto que RRHH) y en cada petición relee en RRHH el estado de la cuenta y sus roles.
- **Roles:** `LOG_COORDINADOR`, `LOG_DESPACHO` y `LOG_RECEPCION` (creados por RRHH) definen las pestañas y los permisos dentro de Logística.
- **Trazabilidad hacia RRHH:** cada evento de la bitácora de tracking guarda el `id_empleado` de quien lo registró, en la columna `log_evento_tracking.id_empleado_responsable`, con FK hacia `rrhh.empleado`.
- **Validaciones contra RRHH:**
  - El operador de una OT debe tener `LOG_DESPACHO` o `LOG_COORDINADOR` y no tener una ausencia ese día.
  - El receptor en muelle debe tener `LOG_RECEPCION` o `LOG_COORDINADOR`.

Logística solo lee el esquema `rrhh` (`SELECT` parametrizado) y nunca escribe en él. Para verificar se usan las cuentas de RRHH #22 (coordinador), #23 (despacho) y #24 (recepción).

**Resumen de resultados**

| # | Escenario | Módulos | Resultado |
|---|---|---|---|
| 1 | Login desde el portal, roles y cierre de sesión | RRHH → Logística | ✅ Aprobado |
| 2 | Responsable de cada evento de tracking | RRHH → Logística | ✅ Aprobado |
| 3 | Operador y receptor rechazados por rol | RRHH → Logística | ✅ Aprobado (validación contra RRHH real; sin prueba por pantalla, ver detalle) |
| 4 | Egreso de stock a nombre del usuario de la sesión | Logística → Inventario | ⚠️ Probado solo con pruebas automatizadas. Prueba real planificada: reintentar el stock de GD-54162 con la sesión de #23, coordinado con Inventario |

---

## Escenario 1: Login desde el portal de RRHH, roles por cuenta y cierre de sesión

- **Módulos:** RRHH (portal y `rrhh.usuario`, `rrhh.empleado`, `rrhh.empleado_rol`) → Logística (cliente y `GET /api/auth/me`).
- **Precondiciones:** cuentas #22, #23 y #24 activas en RRHH, cada una con su rol `LOG_*`. El portal de RRHH redirige con `#token` desde su commit `71a5c27`. Logística está configurada con la URL del portal.
- **Pasos:**
  1. Iniciar sesión en el portal de RRHH con la cuenta #22 y abrir el módulo de Logística.
  2. Verificar que se entra directo, sin una segunda pantalla de login, y que la URL queda sin el token.
  3. Revisar el nombre, el rol y las pestañas del Navbar. Pulsar "Cerrar sesión".
  4. Repetir con #23 y #24.
- **Resultado esperado:**
  - #22 ve Emisión, Tracking y Recepción.
  - #23 ve Emisión y Tracking.
  - #24 ve solo Recepción.
  - "Cerrar sesión" vuelve al portal de RRHH.
  - Abrir Logística sin sesión muestra "Inicia sesión desde el portal del ERP".
- **Resultado obtenido:** ✅
  - Las tres cuentas entran directo desde el portal, con su nombre real.
  - #23 y #22 operaron la consola de tracking (escenario 2).
  - #24 entró a Recepción con el selector de receptor preseleccionado con su nombre.
  - "Cerrar sesión" volvió al portal.
- **Verificación SQL** (roles que lee Logística en cada petición; no selecciona contraseñas):

```sql
SELECT e.id_empleado,
       e.nombre || ' ' || e.apellido AS empleado,
       e.estado AS estado_empleado,
       u.estado AS estado_usuario,
       string_agg(r.nombre, ', ' ORDER BY r.id_rol) AS roles
FROM rrhh.empleado e
JOIN rrhh.usuario u ON u.id_empleado = e.id_empleado
LEFT JOIN rrhh.empleado_rol er ON er.id_empleado = e.id_empleado
LEFT JOIN rrhh.rol r ON r.id_rol = er.id_rol
WHERE e.id_empleado IN (22, 23, 24)
GROUP BY e.id_empleado, e.nombre, e.apellido, e.estado, u.estado
ORDER BY e.id_empleado;
```

Resultado obtenido (09-12-2026):

| id_empleado | empleado | estado_empleado | estado_usuario | roles |
|---|---|---|---|---|
| 22 | Maximiliano Pizarro | activo | activo | LOG_COORDINADOR |
| 23 | Maximo Sazo | activo | activo | LOG_DESPACHO |
| 24 | Nicolas Rojas | activo | activo | LOG_RECEPCION |

---

## Escenario 2: Responsable de cada evento de tracking (trazabilidad hacia RRHH)

- **Módulos:** RRHH (`rrhh.empleado`, sesión del portal) → Logística (`log_evento_tracking`).
- **Precondiciones:**
  - Script `db/ddl/005` aplicado (columna `id_empleado_responsable` con FK hacia `rrhh.empleado`).
  - La guía GD-59682 está confirmada por Inventario y en curso de transporte.
- **Pasos:**
  1. Con la sesión de #23 (despacho), en la consola de tracking, registrar el estado "Despachado" en GD-59682.
  2. Con la sesión de #22 (coordinador), registrar "En tránsito" en la misma guía.
- **Resultado esperado:** cada evento guarda el nombre y el `id_empleado` del usuario de la sesión. El responsable no se puede elegir ni enviar desde el formulario.
- **Resultado obtenido:** ✅
  - Evento 95 ("Despachado"): `id_empleado_responsable = 23`.
  - Evento 96 ("En tránsito"): `id_empleado_responsable = 22`.
  - El evento anterior (92, de noviembre) queda con el campo en `NULL`, como estaba previsto para los eventos antiguos.
- **Verificación SQL:**

```sql
SELECT ev.id, ev.estado, ev.fecha_hora, ev.usuario_responsable, ev.id_empleado_responsable,
       e.nombre || ' ' || e.apellido AS empleado_rrhh
FROM logistica.log_evento_tracking ev
LEFT JOIN rrhh.empleado e ON e.id_empleado = ev.id_empleado_responsable
WHERE ev.guia_id = 'GD-59682'
ORDER BY ev.id;
```

Resultado obtenido (09-12-2026):

| id | estado | fecha_hora | usuario_responsable | id_empleado_responsable |
|---|---|---|---|---|
| 92 | PREPARADO | 2026-11-16 20:48 | Integración E-commerce Ventas | NULL |
| 95 | Despachado | 2026-12-09 16:29 | Maximo Sazo | 23 |
| 96 | En tránsito | 2026-12-09 16:31 | Maximiliano Pizarro | 22 |

---

## Escenario 3: Operador y receptor rechazados por rol (validaciones contra RRHH)

- **Módulos:** RRHH (`rrhh.empleado`, `rrhh.empleado_rol`, `rrhh.solicitud_ausencia`) → Logística (`OperadoresService`, `GET /operadores`, `GET /receptores` y `POST /recepciones`).
- **Precondiciones:** roles del escenario 1.
- **Pasos:**
  1. Validar a #24 (recepción) como **operador de OT** con la regla `validarOperador`.
  2. Validar a #23 (despacho) como **receptor en muelle** con la regla `validarReceptor`.
  3. Como control, validar a #23 como operador y a #24 como receptor.
  4. En la pantalla de recepción, revisar quiénes aparecen en el selector de receptor.
- **Resultado esperado:**
  - #24 como operador → `422`, por no tener `LOG_DESPACHO` ni `LOG_COORDINADOR`.
  - #23 como receptor → `422`, por no tener `LOG_RECEPCION` ni `LOG_COORDINADOR`.
  - Los controles son válidos.
  - El selector solo ofrece receptores válidos.
- **Resultado obtenido:** ✅

  | Regla | Empleado | Respuesta |
  |---|---|---|
  | Operador | #24 | `422` "El empleado 24 no tiene rol LOG_DESPACHO ni LOG_COORDINADOR en RRHH: no puede operar una OT." |
  | Receptor | #23 | `422` "El empleado receptor 23 no tiene rol LOG_RECEPCION ni LOG_COORDINADOR en RRHH: no puede recibir en muelle." |
  | Operador (control) | #23 | Válido, "Maximo Sazo" |
  | Receptor (control) | #24 | Válido, "Nicolas Rojas" |

  - El selector de recepción solo listó a Nicolas Rojas y Maximiliano Pizarro.
  - **Alcance:** las validaciones se ejecutaron contra RRHH real, invocando el servicio. Por pantalla no se intentó registrar una recepción con #23, porque el selector no lo ofrece. Tampoco existe todavía una pantalla para asignar operadores de OT (ELT-36/37 la usarán). El rechazo por HTTP (`422` en `POST /recepciones`) está cubierto por pruebas automatizadas.
- **Verificación SQL** (quién puede ser operador o receptor, y ausencias de hoy):

```sql
SELECT e.id_empleado,
       e.nombre || ' ' || e.apellido AS empleado,
       bool_or(r.nombre IN ('LOG_DESPACHO', 'LOG_COORDINADOR')) AS puede_operar_ot,
       bool_or(r.nombre IN ('LOG_RECEPCION', 'LOG_COORDINADOR')) AS puede_recibir,
       EXISTS (
         SELECT 1 FROM rrhh.solicitud_ausencia sa
         WHERE sa.id_empleado = e.id_empleado
           AND lower(sa.estado::text) IN ('aprobada', 'en_curso')
           AND CURRENT_DATE BETWEEN sa.fecha_inicio::date AND sa.fecha_fin::date
       ) AS ausente_hoy
FROM rrhh.empleado e
JOIN rrhh.empleado_rol er ON er.id_empleado = e.id_empleado
JOIN rrhh.rol r ON r.id_rol = er.id_rol
WHERE e.id_empleado IN (22, 23, 24)
GROUP BY e.id_empleado, e.nombre, e.apellido
ORDER BY e.id_empleado;
```

Esperado: #22 puede operar y recibir, #23 solo operar y #24 solo recibir.

---

## Escenario 4: Egreso de stock a nombre del usuario de la sesión

- **Módulos:** Logística (emisión y reintento de stock de una guía) → Inventario (`POST /movimientos/despacho`, que guarda el empleado en `inventario.inv_movimiento.id_empleado`). RRHH entrega el `id_empleado` de la sesión.
- **Prueba real planificada:** reintentar el stock de la guía **GD-54162** con la sesión de **#23**, coordinado con el grupo de Inventario.
- **Precondiciones:**
  - GD-54162 (OT-4098) está en "Error de stock" desde el 09-12-2026. Al emitirla, Inventario no confirmó el egreso (evento 94: "Datos referenciados inválidos o restricción fallida"). Ese estado permite reintentar.
  - OT-4098 ya está a cargo del #23 (`db/datos/006`).
  - Integración con Inventario en modo real (`INVENTARIO_API_URL` y API key configuradas).
  - El grupo de Inventario confirma que la reserva del pedido sigue `PENDIENTE` y está disponible para revisar el movimiento.
- **Pasos:**
  1. Con la sesión de #23, en la consola de tracking, abrir GD-54162 y pulsar "Reintentar confirmación de stock".
  2. Revisar en la bitácora el evento nuevo. Si Inventario confirma, es "Preparado" e incluye el número de movimiento ("movimiento #N"); si vuelve a fallar, es "Error de stock" con el motivo.
  3. Con el grupo de Inventario, revisar en `inventario.inv_movimiento` el movimiento de ese número.
- **Resultado esperado:**
  - El evento nuevo tiene `usuario_responsable = 'Maximo Sazo'` e `id_empleado_responsable = 23`.
  - Si Inventario confirma, el movimiento de egreso tiene `id_empleado = 23` (quien reintenta), no el operador de picking de la OT.
  - GD-54162 queda en "Preparado".
- **Resultado obtenido:** ⚠️ **Pendiente de ejecutar** (prueba coordinada con Inventario).
  - Al 09-12-2026, ninguna guía se ha emitido ni reintentado con datos reales desde este cambio: los únicos eventos con responsable son el 95 y el 96 (escenario 2). Los eventos 93 y 94 de GD-54162 son anteriores y tienen `id_empleado_responsable` en `NULL`.
  - Lo verificado hasta ahora son pruebas automatizadas, con Inventario simulado: el egreso se envía con el `id_empleado` de la sesión aunque el operador de la OT sea otro, y el reintento se envía con el de quien reintenta.
- **Verificación SQL, lado Logística** (eventos de GD-54162; el último debe ser el del reintento):

```sql
SELECT ev.id, ev.estado, ev.fecha_hora, ev.usuario_responsable,
       ev.id_empleado_responsable, ev.observacion
FROM logistica.log_evento_tracking ev
WHERE ev.guia_id = 'GD-54162'
ORDER BY ev.id;
```

- **Verificación SQL, lado Inventario** (a ejecutar con el grupo de Inventario; `<N>` es el número de movimiento del evento "Preparado"):

```sql
-- Columnas revisadas en information_schema el 09-12-2026:
-- id_movimiento, id_empleado, id_pedido, id_devolucion, fecha_registro, tipo_operacion, estado
SELECT m.id_movimiento, m.id_empleado, m.id_pedido, m.tipo_operacion, m.estado, m.fecha_registro
FROM inventario.inv_movimiento m
WHERE m.id_movimiento = <N>;
```

Si Inventario no confirma el egreso (no hay número de movimiento), se pueden revisar los movimientos del pedido de la OT:

```sql
SELECT m.id_movimiento, m.id_empleado, m.tipo_operacion, m.estado, m.fecha_registro
FROM inventario.inv_movimiento m
WHERE m.id_pedido = (
  SELECT ot.id_pedido
  FROM logistica.log_guia_despacho g
  JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
  WHERE g.id = 'GD-54162'
)
ORDER BY m.id_movimiento DESC;
```

---

## Evidencia complementaria

- **Pruebas automatizadas:** `npm test` ejecuta 322 pruebas, todas aprobadas. Cubren:
  - el login y los tokens (firma, expiración, cuenta bloqueada, sin rol, token `demo` de RRHH);
  - el middleware de autenticación;
  - el adaptador de RRHH en modo BD y simulado;
  - las validaciones de operador y receptor;
  - el responsable de los eventos;
  - el egreso a nombre de la sesión.
- **Scripts de BD aplicados en Neon, en orden:**
  1. `db/ddl/004`: FK hacia `rrhh` y `compras`.
  2. `db/ddl/005`: columna `id_empleado_responsable`.
  3. `db/datos/006`: OT abiertas 4097 a 4100 reasignadas al #23.
- **Detalle técnico:** `docs/INTEGRACION_RRHH.md` (especificación y resultado por fase) y el README, en la sección "Integración con RRHH".
