-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 005: id del empleado responsable de cada evento de la bitácora de tracking
-- Se ejecuta después de 004. Idempotente: se puede correr más de una vez.
-- Solo modifica el esquema logistica. De rrhh solo lee (FK hacia rrhh.empleado).
-- Nota para run-ddl.ts: sin punto y coma dentro de comentarios ni de textos.
--
-- Columna nueva y NULLABLE: los eventos existentes quedan en NULL y nada de lo que ya leen
-- otros módulos (Ventas, Postventa, Finanzas, CRM) cambia. usuario_responsable (texto) se mantiene.
-- Desde la Fase 4, Logística guarda aquí el id_empleado del usuario autenticado que registra el evento.
--
-- FK con el mismo criterio que 004: ON DELETE RESTRICT y NOT VALID (no revisa filas antiguas,
-- que de todos modos son NULL). Si la BD no tiene el esquema rrhh, la FK se omite con NOTICE.
-- =============================================================================

ALTER TABLE logistica.log_evento_tracking
  ADD COLUMN IF NOT EXISTS id_empleado_responsable INTEGER NULL;

COMMENT ON COLUMN logistica.log_evento_tracking.id_empleado_responsable
  IS 'rrhh.empleado del usuario que registró el evento (nulo en eventos anteriores a la Fase 4)';

CREATE INDEX IF NOT EXISTS idx_log_evento_tracking_responsable
  ON logistica.log_evento_tracking (id_empleado_responsable);

DO $$
BEGIN
  ALTER TABLE logistica.log_evento_tracking
    DROP CONSTRAINT IF EXISTS log_evento_tracking_id_empleado_responsable_fkey;
  IF to_regclass('rrhh.empleado') IS NULL THEN
    RAISE NOTICE 'No existe rrhh.empleado en esta BD: id_empleado_responsable queda sin FK';
    RETURN;
  END IF;
  ALTER TABLE logistica.log_evento_tracking
    ADD CONSTRAINT log_evento_tracking_id_empleado_responsable_fkey
    FOREIGN KEY (id_empleado_responsable) REFERENCES rrhh.empleado (id_empleado)
    ON DELETE RESTRICT NOT VALID;
END $$;
