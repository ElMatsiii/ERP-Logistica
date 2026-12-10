# Integración Compras ↔ Logística: recepción de órdenes de compra

**Para:** equipo de Logística · **De:** equipo de Compras · **Fecha:** 08/12/2026

**Base de este documento:** una revisión del código de los dos repositorios, no supuestos.
- Logística: `ElMatsiii/ERP-Logistica`, rama `master`, commit `9dd4db7`.
- Compras: `BrunoPrun0/compras_SI2`, rama `feat/integracion-logistica`.
- La auditoría completa, con la evidencia de cada punto, está en [`docs/auditoria-logistica.md`](auditoria-logistica.md).

---

## 1. Resumen

1. **Compras publica dos vistas** con las OC que pueden recibir mercadería y, por producto, **cuánto falta recibir**. Logística las lee en lugar de leer nuestras tablas.
2. **Hay una sola regla de saldo para los dos módulos:** `pendiente = pedida − (recibida − dañada)`, sumando todas las recepciones de la OC. Logística no acepta más que lo pendiente, y Compras completa la OC cuando lo pendiente llega a 0.
3. **Logística no llama a Compras.** Compras lee `log_recepcion` cada 5 minutos y cambia el estado de la OC por su cuenta.
4. **Les pedimos 11 cambios (§5).** Cuatro se pueden hacer ya (L1, L5, L6, L8); los demás esperan a que se creen nuestras vistas.

Lo que ya hacen bien, y no hay que tocar:
- Recibir solo OC `EMITIDA` o `CON_PROBLEMAS`.
- No escribir nunca en el schema `compras`.
- Sumar por producto las líneas repetidas de una OC.
- Tomar el proveedor desde la OC.
- Registrar una sola vez cada guía del proveedor por OC.

---

## 2. Cómo funciona, paso a paso

1. **Compras emite una OC.** Desde ese momento la OC aparece en la vista `compras.v_oc_recepcion`, y sus productos en `compras.v_oc_recepcion_detalle`, cada uno con la cantidad que **falta recibir**.
2. **Llega el camión.** El operador de Logística abre la OC en su pantalla de muelle. La pantalla lee las vistas y le propone recibir lo que falta.
3. **El operador cuenta lo que llegó** y lo confirma. El servidor de Logística rechaza la recepción si algún producto supera lo que falta.
4. **Logística registra la entrega** como hoy: primero avisa a Inventario para que ingrese las unidades aptas y después guarda el acta en `log_recepcion` y `log_recepcion_detalle`.
5. **Compras revisa las actas cada 5 minutos**, o cuando un ADMIN lo pide, y cambia el estado de la OC:
   - si ya no falta nada → `COMPLETADA`;
   - si falta algo, llegó de más o llegó algo que no se pidió → `CON_PROBLEMAS`.
6. **Si después llega lo que faltaba**, se repiten los pasos 2 a 5 y la OC pasa de `CON_PROBLEMAS` a `COMPLETADA`. Cuando la OC queda `COMPLETADA`, desaparece de las vistas y ya no se puede recibir.

---

## 3. Qué hizo Compras

| Cambio | Archivo (repo de Compras) |
|---|---|
| Vistas `v_oc_recepcion` y `v_oc_recepcion_detalle` | `database/schema/04_vistas_logistica.sql` |
| Sincronizador: lee las recepciones y cambia el estado de la OC | `backend/src/integracion/logistica/recepciones.service.ts` |
| Regla de conformidad (con tests) | `backend/src/integracion/logistica/recepcion.reglas.ts` |
| Una OC `EMITIDA` con recepciones ya no se puede cancelar | `backend/src/ordenes/ordenes.service.ts` (`cancelar`) |
| Contrato y reglas | `docs/decisiones.md` §1.1 |

> **Ojo:** las vistas están escritas y probadas, pero **todavía no están creadas en la BD compartida**. Les avisamos cuando estén. Mientras tanto pueden hacer L1, L5, L6 y L8.

---

## 4. El contrato: vistas de Compras

Ambas son **de solo lectura** y muestran solo las OC en estado `EMITIDA` o `CON_PROBLEMAS`. `CON_PROBLEMAS` significa que llegó incompleta o con daños, así que todavía puede llegar el resto.

### 4.1 `compras.v_oc_recepcion` (una fila por OC)

| Columna | Tipo | Significado |
|---|---|---|
| `id_oc` | int | Id de la OC. Es el valor que va en `log_recepcion.id_oc` |
| `folio` | text | `OC-AAAA-NNNNN`. **Es lo que trae la guía del proveedor:** mostrarlo en la pantalla |
| `id_proveedor` | int | Es el mismo que valida Inventario y el que va en `log_recepcion.id_proveedor` |
| `proveedor` | text | Razón social |
| `rut_nit` | text | RUT del proveedor (`76123456-0`) |
| `estado` | text | `EMITIDA` o `CON_PROBLEMAS` |
| `fecha_emision` | timestamptz | Fecha y hora de emisión |
| `fecha_entrega_esperada` | date | Día comprometido por el proveedor |
| `fecha_ultima_recepcion` | date | Día (hora de Chile) de la última recepción registrada; `null` si todavía no hay ninguna |

### 4.2 `compras.v_oc_recepcion_detalle` (una fila por producto de la OC)

| Columna | Tipo | Significado |
|---|---|---|
| `id` | int | Id de una línea de la OC (la menor, si el producto se repite) |
| `id_oc` | int | OC |
| `id_producto` | int | `inventario.inv_producto.id_producto` |
| `cantidad_esperada` | int | Unidades **pedidas** (si el producto se repite en la OC, se suman) |
| `cantidad_recibida` | int | Σ `cantidad_recibida` de todas sus recepciones |
| `cantidad_danada` | int | Σ `cantidad_danada` de todas sus recepciones |
| `cantidad_apta` | int | `recibida − dañada` (lo que entró a Inventario) |
| `cantidad_pendiente` | int | `max(esperada − apta, 0)`. **Tope de `cantidad_recibida` en la próxima recepción** |

### 4.3 Ejemplo

La OC pide 4 unidades del producto 31.

| Momento | Recibida | Dañada | Apta | Pendiente | Estado de la OC (después de sincronizar) |
|---|---|---|---|---|---|
| Antes de la primera entrega | 0 | 0 | 0 | **4** | `EMITIDA` |
| Llegan 4, 1 dañada | 4 | 1 | 3 | **1** | `CON_PROBLEMAS` (falta 1) |
| El proveedor repone 1 | 5 | 1 | 4 | **0** | `COMPLETADA` |

La unidad dañada que el proveedor repone **no** impide completar la OC.

Compras deja la OC en `CON_PROBLEMAS` en tres casos: si falta algo, si las aptas superan lo pedido o si llega un producto que no está en la OC.

### 4.4 Fechas

- `log_recepcion.fecha_recepcion` es `timestamp` **sin zona** y se escribe en **UTC**, porque la BD está en GMT y Prisma escribe en UTC. Compras la convierte a hora de Chile antes de tomar el día.
- No cambien esta forma de escribirla sin avisarnos. Si la empiezan a guardar en hora local, las fechas de recepción y el indicador de cumplimiento de plazos quedarán corridos.

---

## 5. Cambios que pedimos a Logística

Las rutas y líneas son de `ERP-Logistica` @ `9dd4db7`.

| # | Cambio | Prioridad para el MVP | Espera a |
|---|---|---|---|
| L1 | Ejecutar su DDL 004 en la BD compartida | Alta | L5 |
| L2 | Leer las vistas en vez de nuestras tablas | Alta | Vistas creadas |
| L3 | En el servidor: aceptar como máximo lo pendiente | Alta | Vistas creadas |
| L4 | En la pantalla: proponer lo pendiente | Alta | Vistas creadas |
| L5 | Que el seed no borre ni cree recepciones | Alta | — |
| L6 | No guardar recepciones en memoria si se cae la BD | Media | — |
| L7 | Mostrar el folio de la OC | Media | Vistas creadas |
| L8 | Limpiar estados de OC inexistentes y alinear su documento | Baja | — |
| L9 | Borrar las recepciones de prueba y validar la FK | Al final | Limpieza coordinada |
| L10 | Avisarnos mutuamente antes de cambiar columnas compartidas | Acuerdo | — |
| L11 | No borrar `test_log_rrhh_empleado` todavía | Acuerdo | — |

### L1 · Ejecutar el DDL 004 en la BD compartida

**Situación.** `db/ddl/004_maestros_rrhh_compras.sql` crea las FK de `log_recepcion.id_oc` hacia `compras.compras_oc` y de `id_proveedor` hacia `compras.compras_proveedor`, y apunta el receptor a `rrhh.empleado`. Pero **no se ha ejecutado en la BD compartida**. Al 08/12, `log_recepcion` solo tiene la FK del receptor, y apuntando a `test_log_rrhh_empleado`, la que crea el 002. Su código ya funciona como si el 004 estuviera aplicado, pero la BD no.

**Cómo hacerlo**
1. Primero hacer **L5**. Si no, su seed falla con la nueva FK.
2. Avisar al resto de los grupos y ejecutar `npm run db:ddl` con `DATABASE_URL` apuntando a la BD compartida.
   - Ejecuta los scripts 001 a 004, sentencia por sentencia y sin una transacción que los agrupe. Están hechos para poder correrse varias veces: si algo falla, se corrige y se vuelve a ejecutar.
   - El 004 **modifica datos**: asigna un operador real de RRHH a las OT abiertas.
   - Para crear la FK hacia nuestras tablas, su usuario necesita el permiso `REFERENCES` sobre `compras.compras_oc` y `compras.compras_proveedor`. Si falla por permisos, avísennos.
3. Verificar:
   ```sql
   SELECT conname, confrelid::regclass, convalidated
   FROM pg_constraint WHERE conrelid = 'logistica.log_recepcion'::regclass AND contype = 'f';
   ```
   Deben aparecer `log_recepcion_id_oc_fkey`, `log_recepcion_id_proveedor_fkey` y la del receptor apuntando a `rrhh.empleado`. Las tres con `convalidated = f`, porque se crean como `NOT VALID`: no revisan las filas antiguas (OC 8001–8010), solo las nuevas.

El DDL 004 **no** necesita cambios por lo que hizo Compras: las FK apuntan a tablas que no cambiamos. Una FK no puede apuntar a una vista; la vista es para leer y la FK es para garantizar.

### L2 · Leer las vistas en vez de nuestras tablas

**Dónde:** `server/src/repositories/logistica.repository.ts:112-137` (`SQL_OC_COMPRAS`).

**Cómo:** cambiar el `FROM`. Con las vistas ya no hace falta el `GROUP BY` ni el filtro por estado, y de paso se obtienen el folio y el saldo:

```ts
const SQL_OC_COMPRAS = Prisma.sql`
  SELECT oc.id_oc, oc.folio, oc.id_proveedor, oc.proveedor, oc.rut_nit, oc.estado,
         oc.fecha_emision,
         oc.fecha_entrega_esperada::timestamp AS fecha_entrega_esperada,
         COALESCE(det.detalles, '[]'::json) AS detalles
  FROM compras.v_oc_recepcion oc
  LEFT JOIN LATERAL (
    SELECT json_agg(json_build_object(
             'id', d.id, 'id_oc', d.id_oc, 'id_producto', d.id_producto,
             'cantidad_esperada', d.cantidad_esperada,
             'cantidad_recibida', d.cantidad_recibida,
             'cantidad_danada', d.cantidad_danada,
             'cantidad_pendiente', d.cantidad_pendiente
           ) ORDER BY d.id_producto) AS detalles
    FROM compras.v_oc_recepcion_detalle d
    WHERE d.id_oc = oc.id_oc
  ) det ON true`;
```

- El `WHERE oc.estado IN (...)` de `getComprasPendientes` (`:807`) puede quedarse, aunque ya no es necesario.
- **Cambio de comportamiento:** `getCompraById` (`:818`) ya no encontrará las OC en otros estados (`COMPLETADA`, `CANCELADA`, etc.). Hoy esas OC responden 409 ("no admite recepciones"); con la vista responderán 404. Sugerimos un mensaje como *"La OC no existe o no admite recepciones"*.
- Agregar `folio`, `rut_nit` y los campos de saldo a la interfaz `OrdenCompraCompras` (`:95-103`) y al tipo `OrdenCompra` del cliente (`client/src/types/index.ts:186`).

### L3 · En el servidor: aceptar como máximo lo pendiente

**Situación.**
- La `cantidad_esperada` que se valida la manda el navegador (`RecepcionMuelle.tsx:247`), y siempre es el **total** de la OC.
- La regla `recibida ≤ esperada` se aplica **a cada entrega por separado** (`server/src/domain/cubicacion.ts:342`), sin contar las anteriores.
- No se rechaza un producto repetido dentro de una misma recepción (`logistica.service.ts:828` solo revisa que pertenezca a la OC).

Con eso, una segunda entrega puede superar lo pedido. Inventario ingresa el exceso y Compras deja la OC en `CON_PROBLEMAS`.

**Cómo (en `registrarRecepcion`, `logistica.service.ts:785`):**
1. Ignorar la `cantidad_esperada` que manda el cliente y usar la `cantidad_pendiente` de la vista (la OC ya se lee en `:809`).
2. Validar `cantidad_recibida ≤ cantidad_pendiente` por producto, con un mensaje como: *"Del producto X faltan 2 unidades; no se pueden recibir 4"*.
3. Rechazar un `id_producto` repetido dentro de `lineas`.
4. En `log_recepcion_detalle.cantidad_esperada` guardar lo pendiente al momento de recibir, para que el acta muestre lo que se esperaba en **esa** entrega.

**Dos recepciones de la misma OC al mismo tiempo.** Ambas podrían ver el mismo pendiente. Lo ideal es volver a leer lo pendiente dentro de la transacción que guarda el acta, con `SELECT pg_advisory_xact_lock(<id_oc>)` al inicio. Pero como ustedes llaman a Inventario **antes** de esa transacción, el bloqueo no cubre todo el proceso. Para el MVP el riesgo es bajo. Si pasara, Compras lo detecta: la OC queda en `CON_PROBLEMAS` con el comentario "llegó de más".

### L4 · En la pantalla: proponer lo pendiente

**Dónde:** `client/src/components/RecepcionMuelle.tsx`.
- `:140`: hoy propone recibir `d.cantidad_esperada` (el total). Debe proponer `d.cantidad_pendiente`.
- `:200`, `:553`, `:575`: mostrar "Pendientes: N de M" y usar lo pendiente como máximo.
- Ocultar o marcar los productos con `cantidad_pendiente = 0`.

### L5 · Que el seed no borre ni cree recepciones

**Situación.** `prisma/seed.ts`:
- `:16-17` borra **todas** las filas de `log_recepcion*` con `deleteMany({})`;
- `:765-799` inserta recepciones contra las OC de prueba 8001–8010;
- `:895-896` reinicia sus secuencias.

**Riesgos**
- Si se ejecuta contra la BD compartida, borra el respaldo de los cambios de estado de nuestras OC: quedarían OC `COMPLETADA` sin ninguna recepción que lo justifique.
- Con la FK del 004, insertar recepciones contra 8001–8010 **falla**.

**Cómo:** quitar esas tres partes. En la BD compartida, las recepciones solo deben crearse desde la aplicación. Opcionalmente, que el seed se detenga si `DATABASE_URL` no es local, salvo con una variable explícita.

### L6 · No guardar recepciones en memoria si se cae la BD

**Situación.** Si hay un error de conexión, `registrarRecepcionTransaccional` (`logistica.repository.ts:927-951`) guarda el acta en memoria y responde con éxito. Pero Inventario **ya** registró el ingreso (`logistica.service.ts:866`). El operador ve "registrada", Compras nunca ve el acta y el acta se pierde al reiniciar el servidor.

**Cómo:** en esa función, ante un error de conexión, relanzar el error en vez de guardar en memoria. Su servicio ya tiene el mensaje adecuado (`logistica.service.ts:899-903`: *"Inventario registró el ingreso… Vuelva a confirmar la misma recepción"*), e Inventario no duplica el ingreso al reintentar. Las **lecturas** pueden seguir usando memoria si quieren.

### L7 · Mostrar el folio de la OC

**Situación.** `RecepcionMuelle.tsx:438` y `:889` muestran `OC-{id_oc}` (por ejemplo `OC-14`), pero la guía del proveedor y Compras usan `OC-2026-00014`.

**Cómo:** usar `folio`, que llega gracias a L2.
- En el historial de recepciones (`:889`), las OC ya completadas no están en la vista. Ahí pueden seguir mostrando el id, o pedirnos una vista de folios si la necesitan.

### L8 · Limpiar estados de OC inexistentes y alinear su documento

- `RecepcionMuelle.tsx:97` y `:464` comparan con `'RECIBIDA'` y `'PARCIAL'`, que no son estados de OC. Los estados de OC son: `BORRADOR`, `EMITIDA`, `COMPLETADA`, `CON_PROBLEMAS`, `CANCELADA`.
- En `DOCUMENTO_REQUERIMIENTOS_MODULO_LOGISTICA.md`:
  - `:144` dice `'EMITIDA' / 'APROBADA'`. Debe decir `'EMITIDA' / 'CON_PROBLEMAS'`.
  - `:155` lista `COMPLETA / PARCIAL_CON_FALTANTE / RECHAZADA_POR_DANO`, pero el código usa `CONFORME / CON_OBSERVACIONES / PARCIAL`. Además, ese estado describe **una entrega**, no la OC.
  - `:156` y `:309`: `fecha_recepcion_real` la calcula Compras, y la comunicación es **solo por lectura de la BD** (no hay REST entre los dos módulos).
- Dejar escrito que **las actas no se anulan**. Si algún día se agrega una anulación, avísennos qué valor de `estado` usarán, para ignorar esas actas.

### L9 · Borrar las recepciones de prueba y validar la FK (al final)

Cuando la integración esté completa, hay que limpiar los datos de prueba de **forma coordinada**: primero Inventario, después Logística y por último Compras. Logística borra sus recepciones de prueba (las 12 contra las OC 8001–8010) y después ejecuta:

```sql
ALTER TABLE logistica.log_recepcion VALIDATE CONSTRAINT log_recepcion_id_oc_fkey;
ALTER TABLE logistica.log_recepcion VALIDATE CONSTRAINT log_recepcion_id_proveedor_fkey;
```

Coordinaremos el día y el orden exactos.

### L10 · Acuerdo: avisarnos antes de cambiar lo que el otro usa

- **Logística avisa** antes de cambiar o borrar en `log_recepcion` o `log_recepcion_detalle` alguna de estas columnas: `id`, `id_oc`, `fecha_recepcion`, `id_empleado_receptor`, `recepcion_id`, `id_producto`, `cantidad_recibida`, `cantidad_danada`. Nuestras vistas y el sincronizador las usan, y PostgreSQL no les dejará borrarlas mientras la vista exista.
- **Compras avisa** antes de cambiar las columnas de las vistas, o las tablas y columnas a las que apuntan sus FK (`compras_oc.id_oc`, `compras_proveedor.id_proveedor`).

### L11 · Acuerdo: no borrar `logistica.test_log_rrhh_empleado` todavía

Compras todavía lee sus empleados de esa tabla, porque RRHH aún no incorpora al equipo de Compras. Les avisaremos cuando pasemos a `rrhh.empleado`.

---

## 6. Orden sugerido

```
Ya:                L5 → L1 → L6 → L8
Vistas creadas:    L2 → L3 → L4 → L7 → probar con una OC real (parcial + complemento + daño)
Al final:          limpieza coordinada (L9) y seed de la demo
```

Para probar juntos: Compras emite una OC; Logística registra una entrega parcial con un daño; un ADMIN de Compras fuerza la sincronización (`POST /api/integracion/recepciones/sincronizar`) y la OC pasa a `CON_PROBLEMAS`; Logística registra el complemento; se sincroniza de nuevo y la OC pasa a `COMPLETADA`.
