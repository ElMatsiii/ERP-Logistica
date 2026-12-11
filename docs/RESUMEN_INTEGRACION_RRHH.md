# Pruebas de integración cruzada: Logística ↔ RRHH (Sprint 4)

**Módulo:** Logística y Transporte (Grupo 6) · **Fecha de las pruebas:** 09-12-2026 y 11-12-2026 · **Entorno:** BD del curso en Neon, `AUTH_MODO=jwt`, `RRHH_MODO=bd` y el secreto JWT compartido con RRHH. Los secretos no se incluyen en este documento.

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
| 1 | Login desde el portal, roles y cierre de sesión | RRHH → Logística | Aprobado (validado con #22, #23 y #24) |
| 2 | Responsable de cada evento de tracking | RRHH → Logística | Aprobado (eventos 95 y 96) |
| 3 | Operador y receptor rechazados por rol | RRHH → Logística | Aprobado (HTTP 422 contra RRHH real) |
| 4 | Egreso de stock a nombre del usuario de la sesión | Logística → Inventario | Aprobado (GD-58454 / OT-V-32, mov. #182 con id_empleado #22) |
| 5 | Recepción de una orden de compra | Compras → Logística → Inventario | Aprobado (OC #347, rec. #17, mov. #179, OC COMPLETADA) |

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
- **Resultado obtenido:** Aprobado.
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
- **Resultado obtenido:** Aprobado.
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
- **Resultado obtenido:** Aprobado.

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

- **Módulos:** Ventas (`id_pedido = 32`) → Logística (emisión de guía de despacho) → Inventario (`POST /api/v1/movimientos/despacho`, que guarda el empleado en `inventario.inv_movimiento.id_empleado`). RRHH entrega el `id_empleado` de la sesión.
- **Precondiciones:**
  - `OT-V-32` (importada desde Ventas para el pedido `#32`, producto `#2` *The City Tower*, cantidad `1`, comuna *La Serena*) en estado `CERRADO`, con operador de picking `#23` (Maximo Sazo).
  - Reserva `#180` del pedido `#32` en estado `PENDIENTE` en `inventario.inv_movimiento`.
  - Integración con Inventario en modo real (`INVENTARIO_API_URL` y `INVENTARIO_API_KEY` configuradas) y sesión RRHH activa con `#22` (Maximiliano Pizarro), distinto al operador de picking `#23`.
- **Pasos:**
  1. Con la sesión de `#22` (coordinador), en **Emisión de Guía**, seleccionar `OT-V-32`, elegir transportista con cobertura vigente en *La Serena* (*Blue Express*) y pulsar **"Emitir guía y confirmar egreso con Inventario"**.
  2. Revisar los eventos creados en `logistica.log_evento_tracking` para la guía emitida (`GD-58454`).
  3. Verificar en `inventario.inv_movimiento` el estado de la reserva `#180` y el movimiento de `EGRESO` generado.
- **Resultado esperado:**
  - Los eventos nuevos tienen `usuario_responsable = 'Maximiliano Pizarro'` e `id_empleado_responsable = 22`.
  - La guía `GD-58454` pasa a `"Preparado"` indicando el número de movimiento de Inventario.
  - El movimiento de `EGRESO` en Inventario queda registrado con `id_empleado = 22` (usuario de la sesión que emite), no con `#23` (operador de picking de la OT), y la reserva `#180` pasa a `COMPLETADO`.
- **Resultado obtenido (11-12-2026):** Aprobado.
  - Guía `GD-58454` (`BLU-2026-907445`) creada y confirmada en estado `"Preparado"`.
  - Evento `#608` (`Pendiente de stock`) y evento `#609` (`Preparado`: `"Inventario confirmó el egreso de stock (movimiento #182)."`), ambos con `id_empleado_responsable = 22`.
  - En Inventario, la reserva `#180` pasó a `COMPLETADO` y el egreso `#182` quedó en `COMPLETADO` con `id_empleado = 22` (1 unidad del producto `#2` en bodega `#4`).
  - Nota: la guía histórica `GD-54162` (`OT-4098`, pedido `10301`) mantiene su reserva `#161` en `PENDIENTE` en Inventario si se desea probar adicionalmente el flujo de reintento desde Tracking.
- **Verificación SQL, lado Logística:**

```sql
SELECT ev.id, ev.estado, ev.fecha_hora, ev.usuario_responsable,
       ev.id_empleado_responsable, ev.observacion
FROM logistica.log_evento_tracking ev
WHERE ev.guia_id = 'GD-58454'
ORDER BY ev.id;
```

Resultado obtenido (11-12-2026):

| id | estado | fecha_hora (UTC) | usuario_responsable | id_empleado_responsable | observacion |
|---|---|---|---|---|---|
| 608 | Pendiente de stock | 2026-12-11 04:07:22 | Maximiliano Pizarro | 22 | Guía creada para OT OT-V-32 con tracking BLU-2026-907445. Esperando que Inventario confirme el egreso de stock. |
| 609 | Preparado | 2026-12-11 04:07:24 | Maximiliano Pizarro | 22 | Inventario confirmó el egreso de stock (movimiento #182). |

- **Verificación SQL, lado Inventario:**

```sql
SELECT m.id_movimiento, m.id_empleado, m.id_pedido, m.tipo_operacion, m.estado, m.fecha_registro
FROM inventario.inv_movimiento m
WHERE m.id_pedido = 32
ORDER BY m.id_movimiento;
```

Resultado obtenido (11-12-2026):

| id_movimiento | id_empleado | id_pedido | tipo_operacion | estado | fecha_registro (UTC) |
|---|---|---|---|---|---|
| 180 | NULL | 32 | RESERVA | COMPLETADO | 2026-12-11 03:08:39 |
| 182 | 22 | 32 | EGRESO | COMPLETADO | 2026-12-11 04:07:24 |

---

## Escenario 5: Recepción de una orden de compra (Compras → Logística → Inventario)

- **Módulos:** Compras (`compras.compras_oc`, `compras.compras_detalle`) → Logística (`POST /api/logistica/recepciones`, `log_recepcion`) → Inventario (`POST /api/v1/movimientos/recepcion`, `inv_movimiento`, `inv_recepciones_compra`). RRHH valida al receptor (`LOG_RECEPCION` o `LOG_COORDINADOR`).
- **Precondiciones:**
  - Órdenes de compra en estado recepcionable (`EMITIDA` o `CON_PROBLEMAS`) en `compras.compras_oc` (ej. OC `#347`, `#6` y `#14`).
  - Integración con Inventario en modo real y servicio de Compras activo para sincronizar recepciones.
  - Sesión RRHH activa con usuario habilitado para recibir en muelle (`#22` Maximiliano Pizarro o `#39`).
- **Pasos:**
  1. Abrir la pestaña **Recepción en Muelle** en Logística y seleccionar la OC `#347` (proveedor `#9`).
  2. Ingresar el número de guía del proveedor (`OC-2026-00347`), bodega destino (`#1`), receptor (`#22`) y cantidades conformes (`6` unidades del producto `#28`).
  3. Confirmar la recepción y verificar el registro en `logistica.log_recepcion`, el ingreso en `inventario.inv_movimiento` / `inventario.inv_recepciones_compra` y la actualización de estado en `compras.compras_oc`.
- **Resultado esperado:**
  - Logística guarda el acta de recepción con `id_empleado_receptor = 22` y estado `CONFORME`.
  - Inventario crea el movimiento `INGRESO` en `COMPLETADO` con `id_empleado = 22` y su vínculo en `inv_recepciones_compra`.
  - Compras actualiza `compras.compras_oc` de la OC recibida a estado `COMPLETADA`.
- **Resultado obtenido (11-12-2026):** Aprobado (validado en tres OCs reales: `#6`, `#347` y `#14`).
  - Para **OC `#347`**: recepción `#17` (`CONFORME`, receptor `#22`), movimiento de ingreso `#179` (`INGRESO`, `COMPLETADO`, `id_empleado = 22`, 6 u. producto `#28` en bodega `#1`), OC `#347` en estado `COMPLETADA` en Compras.
  - Evidencia adicional: **OC `#6`** (recepción `#16`, movimiento `#178`, `id_empleado = 22`, OC `COMPLETADA`) y **OC `#14`** (recepción `#18`, movimiento `#181`, `id_empleado = 39`, OC `COMPLETADA`).
- **Verificación SQL cruzada (Logística + Inventario + Compras):**

```sql
SELECT r.id AS id_recepcion,
       r.id_oc,
       r.estado AS estado_recepcion,
       r.id_empleado_receptor,
       r.nro_guia_proveedor,
       rc.id_movimiento,
       m.id_empleado AS id_empleado_inventario,
       m.tipo_operacion,
       m.estado AS estado_movimiento,
       oc.estado AS estado_oc_compras
FROM logistica.log_recepcion r
JOIN inventario.inv_recepciones_compra rc
  ON rc.id_oc = r.id_oc AND rc.nro_guia_proveedor = r.nro_guia_proveedor
JOIN inventario.inv_movimiento m ON m.id_movimiento = rc.id_movimiento
JOIN compras.compras_oc oc ON oc.id_oc = r.id_oc
WHERE r.id IN (16, 17, 18)
ORDER BY r.id;
```

Resultado obtenido (11-12-2026):

| id_recepcion | id_oc | estado_recepcion | id_empleado_receptor | nro_guia_proveedor | id_movimiento | id_empleado_inventario | tipo_operacion | estado_movimiento | estado_oc_compras |
|---|---|---|---|---|---|---|---|---|---|
| 16 | 6 | CONFORME | 22 | GP-TEST-01 | 178 | 22 | INGRESO | COMPLETADO | COMPLETADA |
| 17 | 347 | CONFORME | 22 | OC-2026-00347 | 179 | 22 | INGRESO | COMPLETADO | COMPLETADA |
| 18 | 14 | CONFORME | 39 | OC-2026-00014 | 181 | 39 | INGRESO | COMPLETADO | COMPLETADA |

---

## Evidencia complementaria

- **Pruebas automatizadas:** `npm test` ejecuta 383 pruebas, todas aprobadas. Cubren:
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
