-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 004: operador, receptor, OC y proveedor apuntan a los maestros reales
-- Se ejecuta después de 003. Idempotente: se puede correr más de una vez.
-- Solo modifica el esquema logistica. De rrhh y compras solo lee.
-- Nota para run-ddl.ts: sin punto y coma dentro de comentarios ni de textos.
--
-- Motivo: Inventario agregó FK de inv_movimiento.id_empleado hacia rrhh.empleado y valida
-- la OC de cada recepción contra compras.compras_oc. Los ids de prueba de Logística
-- (empleados 301 a 310 y OC 8001 a 8010) no existen en esos maestros y la API de Inventario
-- responde 400 o 404 al despachar o recibir.
--
-- NOT VALID: no revisa las filas antiguas (OT cerradas y recepciones históricas con ids de
-- prueba), solo las nuevas o las que cambien la columna con FK.
-- Si la BD no tiene los esquemas rrhh o compras (entorno local), esas FK se omiten con NOTICE.
-- =============================================================================

-- 1. Operador de la OT y receptor en muelle -> rrhh.empleado
-- Las OT que siguen abiertas reciben un empleado real de Logística para poder despacharlas.
DO $$
DECLARE
  v_id INTEGER;
  v_nombre TEXT;
BEGIN
  -- La FK hacia test_log_rrhh_empleado (de 002) se quita siempre: Logística ya no la usa para
  -- operadores ni receptores. La tabla no se borra: Compras todavía lee de ella sus empleados
  -- (acuerdo L11 de docs/integracion-compras.md)
  ALTER TABLE logistica.log_ot_picking DROP CONSTRAINT IF EXISTS log_ot_picking_id_operador_fkey;
  ALTER TABLE logistica.log_recepcion DROP CONSTRAINT IF EXISTS log_recepcion_id_empleado_receptor_fkey;

  IF to_regclass('rrhh.empleado') IS NULL THEN
    RAISE NOTICE 'No existe rrhh.empleado en esta BD: operador y receptor quedan sin FK';
    RETURN;
  END IF;

  -- Empleado activo con rol LOG_* o con cargo de Logística en su contrato activo
  SELECT e.id_empleado, e.nombre || ' ' || e.apellido
    INTO v_id, v_nombre
  FROM rrhh.empleado e
  WHERE lower(e.estado::text) = 'activo'
    AND (
      EXISTS (
        SELECT 1 FROM rrhh.empleado_rol er
        JOIN rrhh.rol r ON r.id_rol = er.id_rol
        WHERE er.id_empleado = e.id_empleado AND left(upper(r.nombre::text), 4) = 'LOG_'
      )
      OR EXISTS (
        SELECT 1 FROM rrhh.contrato ct
        JOIN rrhh.contrato_cargo cc ON cc.id_contrato = ct.id_contrato
        JOIN rrhh.cargo c ON c.id_cargo = cc.id_cargo
        WHERE ct.id_empleado = e.id_empleado
          AND lower(ct.estado::text) = 'activo'
          AND c.nombre::text ILIKE '%log_stica%'
      )
    )
  ORDER BY e.id_empleado
  LIMIT 1;

  IF v_id IS NULL THEN
    RAISE NOTICE 'RRHH no tiene empleados de Logística: las OT abiertas conservan su operador';
  ELSE
    UPDATE logistica.log_ot_picking ot
    SET id_operador = v_id,
        nombre_operador = v_nombre
    WHERE ot.estado::text <> 'CERRADO'
      AND NOT EXISTS (SELECT 1 FROM rrhh.empleado e WHERE e.id_empleado = ot.id_operador);
  END IF;

  ALTER TABLE logistica.log_ot_picking
    ADD CONSTRAINT log_ot_picking_id_operador_fkey
    FOREIGN KEY (id_operador) REFERENCES rrhh.empleado (id_empleado)
    ON DELETE RESTRICT NOT VALID;

  ALTER TABLE logistica.log_recepcion
    ADD CONSTRAINT log_recepcion_id_empleado_receptor_fkey
    FOREIGN KEY (id_empleado_receptor) REFERENCES rrhh.empleado (id_empleado)
    ON DELETE RESTRICT NOT VALID;
END $$;

-- 2. OC y proveedor de la recepción -> compras.compras_oc y compras.compras_proveedor
DO $$
BEGIN
  IF to_regclass('compras.compras_oc') IS NULL THEN
    RAISE NOTICE 'No existe compras.compras_oc en esta BD: se omite log_recepcion_id_oc_fkey';
  ELSE
    ALTER TABLE logistica.log_recepcion DROP CONSTRAINT IF EXISTS log_recepcion_id_oc_fkey;
    ALTER TABLE logistica.log_recepcion
      ADD CONSTRAINT log_recepcion_id_oc_fkey
      FOREIGN KEY (id_oc) REFERENCES compras.compras_oc (id_oc)
      ON DELETE RESTRICT NOT VALID;
  END IF;

  IF to_regclass('compras.compras_proveedor') IS NULL THEN
    RAISE NOTICE 'No existe compras.compras_proveedor en esta BD: se omite log_recepcion_id_proveedor_fkey';
  ELSE
    ALTER TABLE logistica.log_recepcion DROP CONSTRAINT IF EXISTS log_recepcion_id_proveedor_fkey;
    ALTER TABLE logistica.log_recepcion
      ADD CONSTRAINT log_recepcion_id_proveedor_fkey
      FOREIGN KEY (id_proveedor) REFERENCES compras.compras_proveedor (id_proveedor)
      ON DELETE RESTRICT NOT VALID;
  END IF;
END $$;
