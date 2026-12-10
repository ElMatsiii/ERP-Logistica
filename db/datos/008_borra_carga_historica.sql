-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 008: borra la carga histórica de db/datos/007 (guías GD-HIST-* y OT OT-HIST-*)
--
-- SE APLICA A MANO EN DBEAVER, en este orden:
--   1. Ejecutar desde BEGIN hasta el primer SELECT y revisar cuántas filas se van a borrar.
--   2. Ejecutar los DELETE y el SELECT de verificación (todo debe quedar en 0).
--   3. Si todo cuadra, COMMIT. Si no, ROLLBACK.
-- Solo borra filas de la carga histórica (prefijos GD-HIST- y OT-HIST-). No toca guías ni OT reales.
-- Orden obligatorio: primero las guías (sus bultos, contenido de bultos, eventos e incidencias se
-- borran por ON DELETE CASCADE) y después las OT (sus líneas se borran por CASCADE). Al revés falla,
-- porque log_guia_despacho.ot_id tiene ON DELETE RESTRICT.
-- =============================================================================

BEGIN;

-- 1. Lo que se va a borrar (revisar antes de continuar)
SELECT 'log_ot_picking' AS tabla, count(*) AS filas FROM logistica.log_ot_picking WHERE id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_ot_picking_detalle', count(*) FROM logistica.log_ot_picking_detalle WHERE ot_id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_guia_despacho', count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto', count(*) FROM logistica.log_bulto WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto_detalle', count(*) FROM logistica.log_bulto_detalle bd JOIN logistica.log_bulto b ON b.id = bd.bulto_id WHERE b.guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_evento_tracking', count(*) FROM logistica.log_evento_tracking WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_incidencia', count(*) FROM logistica.log_incidencia WHERE guia_id LIKE 'GD-HIST-%';

-- 2. Guías históricas (arrastra bultos, contenido de bultos, eventos e incidencias)
DELETE FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%';

-- 3. OT históricas (arrastra sus líneas). Solo las que ya no tienen guía, por seguridad
DELETE FROM logistica.log_ot_picking ot
WHERE ot.id LIKE 'OT-HIST-%'
  AND NOT EXISTS (SELECT 1 FROM logistica.log_guia_despacho g WHERE g.ot_id = ot.id);

-- 4. Verificación: todo en 0
SELECT 'log_ot_picking' AS tabla, count(*) AS filas FROM logistica.log_ot_picking WHERE id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_ot_picking_detalle', count(*) FROM logistica.log_ot_picking_detalle WHERE ot_id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_guia_despacho', count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto', count(*) FROM logistica.log_bulto WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_evento_tracking', count(*) FROM logistica.log_evento_tracking WHERE guia_id LIKE 'GD-HIST-%';

COMMIT;
