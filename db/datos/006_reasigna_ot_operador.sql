-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 006: reasigna al empleado #23 (Maximo Sazo, LOG_DESPACHO) las OT abiertas del #5
--
-- Motivo: db/ddl/004 asignó las OT abiertas al #5 (Constanza Vergara), que no tiene rol LOG_*
-- y no se usará en Logística. La regla del operador exige LOG_DESPACHO o LOG_COORDINADOR.
--
-- SE APLICA A MANO EN DBEAVER, después de 004 y 005, en este orden:
--   1. Ejecutar desde BEGIN hasta el primer SELECT y revisar las filas que se van a cambiar.
--   2. Ejecutar el UPDATE y el SELECT de verificación (debe devolver 0 filas).
--   3. Si todo cuadra, COMMIT. Si no, ROLLBACK.
-- OT abierta = estado distinto de CERRADO (mismo criterio que 004).
-- Solo modifica logistica.log_ot_picking. De rrhh solo lee.
-- Si el #23 no existe o no está activo en rrhh.empleado, el UPDATE no cambia ninguna fila.
--
-- Vive en db/datos (y no en db/ddl) a propósito: npm run db:ddl solo ejecuta db/ddl, y este
-- script es una corrección de datos con BEGIN y COMMIT que se revisa y aplica a mano, una vez.
-- =============================================================================

BEGIN;

-- 1. Filas que se van a reasignar (revisar antes de continuar)
SELECT ot.id, ot.id_pedido, ot.estado, ot.id_operador, ot.nombre_operador
FROM logistica.log_ot_picking ot
WHERE ot.id_operador = 5
  AND ot.estado::text <> 'CERRADO'
ORDER BY ot.id;

-- 2. Reasignación al #23. El nombre se toma de rrhh.empleado (nombre y apellido)
UPDATE logistica.log_ot_picking ot
SET id_operador = e.id_empleado,
    nombre_operador = trim(e.nombre::text || ' ' || COALESCE(e.apellido::text, ''))
FROM rrhh.empleado e
WHERE e.id_empleado = 23
  AND lower(e.estado::text) = 'activo'
  AND ot.id_operador = 5
  AND ot.estado::text <> 'CERRADO';

-- 3. Verificación: no debe quedar ninguna OT abierta con el #5
SELECT ot.id, ot.estado, ot.id_operador, ot.nombre_operador
FROM logistica.log_ot_picking ot
WHERE ot.id_operador = 5
  AND ot.estado::text <> 'CERRADO';

COMMIT;
