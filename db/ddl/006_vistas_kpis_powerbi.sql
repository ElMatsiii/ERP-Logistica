-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 006: vistas analíticas de solo lectura para KPIs y Power BI (Sprint 4)
-- Se ejecuta después de 005. Idempotente (CREATE OR REPLACE VIEW).
-- Solo crea vistas dentro del esquema `logistica` y solo consulta tablas `logistica.*`.
-- Nota para run-ddl.ts: sin punto y coma dentro de comentarios ni de textos.
-- =============================================================================

-- 1. Vista principal de despachos (grano: 1 fila por guía de despacho)
CREATE OR REPLACE VIEW logistica.v_kpi_despachos AS
WITH eventos_agg AS (
  SELECT
    e.guia_id,
    MIN(e.fecha_hora) FILTER (WHERE e.estado = 'Preparado') AS fecha_preparado,
    MIN(e.fecha_hora) FILTER (WHERE e.estado = 'Despachado') AS fecha_despacho,
    MIN(e.fecha_hora) FILTER (WHERE e.estado = 'En tránsito') AS fecha_en_transito,
    MIN(e.fecha_hora) FILTER (WHERE e.estado = 'Entrega Fallida') AS fecha_primer_intento_fallido,
    MAX(e.fecha_hora) FILTER (WHERE e.estado = 'Entregado conforme') AS fecha_entrega,
    COUNT(*) FILTER (WHERE e.estado = 'Entrega Fallida')::INTEGER AS cantidad_intentos_fallidos,
    COUNT(*)::INTEGER AS total_eventos
  FROM logistica.log_evento_tracking e
  GROUP BY e.guia_id
),
bultos_agg AS (
  SELECT
    b.guia_id,
    COUNT(*)::INTEGER AS cantidad_bultos,
    ROUND(SUM(b.largo_cm * b.alto_cm * b.ancho_cm), 2) AS volumen_total_cm3
  FROM logistica.log_bulto b
  GROUP BY b.guia_id
),
unidades_ot AS (
  SELECT
    d.ot_id,
    SUM(d.cant_solicitada)::INTEGER AS unidades_solicitadas,
    SUM(d.cant_recolectada)::INTEGER AS unidades_despachadas
  FROM logistica.log_ot_picking_detalle d
  GROUP BY d.ot_id
),
incidencias_agg AS (
  SELECT
    i.guia_id,
    COUNT(*)::INTEGER AS cantidad_incidencias,
    BOOL_OR(i.id_caso_postventa IS NOT NULL) AS derivada_postventa,
    BOOL_OR(i.resuelta) AS incidencia_resuelta
  FROM logistica.log_incidencia i
  GROUP BY i.guia_id
)
SELECT
  g.id AS guia_id,
  g.ot_id,
  ot.id_pedido,
  g.num_seguimiento,
  g.estado_actual,
  (g.id LIKE 'GD-HIST-%') AS es_carga_historica,
  ot.id_operador,
  ot.nombre_operador,
  g.transportista_id,
  t.nombre AS transportista,
  g.servicio_id,
  s.nombre AS servicio,
  s.dias_transito_comprometidos,
  co.id AS comuna_id,
  co.nombre AS comuna,
  re.id AS region_id,
  re.nombre AS region,
  ot.fecha_creacion AS fecha_creacion_ot,
  g.fecha_emision,
  CAST(g.fecha_emision AS DATE) AS fecha_emision_dia,
  EXTRACT(YEAR FROM g.fecha_emision)::INTEGER AS anio_emision,
  EXTRACT(MONTH FROM g.fecha_emision)::INTEGER AS mes_emision,
  TO_CHAR(g.fecha_emision, 'YYYY-MM') AS periodo_emision,
  ev.fecha_preparado,
  ev.fecha_despacho,
  ev.fecha_en_transito,
  ev.fecha_primer_intento_fallido,
  ev.fecha_entrega,
  CAST(ev.fecha_entrega AS DATE) AS fecha_entrega_dia,
  g.costo_envio,
  g.factor_volumetrico_aplicado,
  g.peso_real_total_kg,
  g.peso_volumetrico_total_kg,
  GREATEST(g.peso_real_total_kg, g.peso_volumetrico_total_kg) AS peso_cobrado_kg,
  (g.peso_volumetrico_total_kg > g.peso_real_total_kg) AS cobrado_por_volumen,
  ROUND(
    g.costo_envio / NULLIF(GREATEST(g.peso_real_total_kg, g.peso_volumetrico_total_kg), 0),
    2
  ) AS costo_por_kg_cobrado,
  COALESCE(bu.cantidad_bultos, 0) AS cantidad_bultos,
  COALESCE(bu.volumen_total_cm3, 0) AS volumen_total_cm3,
  COALESCE(uo.unidades_solicitadas, 0) AS unidades_solicitadas,
  COALESCE(uo.unidades_despachadas, 0) AS unidades_despachadas,
  CASE
    WHEN ot.fecha_creacion IS NOT NULL AND g.fecha_emision >= ot.fecha_creacion
    THEN ROUND((EXTRACT(EPOCH FROM (g.fecha_emision - ot.fecha_creacion)) / 3600.0)::NUMERIC, 2)
    ELSE NULL
  END AS horas_preparacion,
  CASE
    WHEN ev.fecha_entrega IS NOT NULL AND ev.fecha_despacho IS NOT NULL AND ev.fecha_entrega >= ev.fecha_despacho
    THEN ROUND((EXTRACT(EPOCH FROM (ev.fecha_entrega - ev.fecha_despacho)) / 3600.0)::NUMERIC, 2)
    ELSE NULL
  END AS horas_transito,
  CASE
    WHEN ev.fecha_entrega IS NOT NULL AND ev.fecha_despacho IS NOT NULL AND ev.fecha_entrega >= ev.fecha_despacho
    THEN ROUND((EXTRACT(EPOCH FROM (ev.fecha_entrega - ev.fecha_despacho)) / 86400.0)::NUMERIC, 2)
    ELSE NULL
  END AS dias_transito_real,
  (g.estado_actual = 'Entregado conforme') AS entregado,
  CASE
    WHEN g.estado_actual = 'Entregado conforme'
      AND ev.fecha_entrega IS NOT NULL
      AND ev.fecha_despacho IS NOT NULL
    THEN (ev.fecha_entrega - ev.fecha_despacho) <= (s.dias_transito_comprometidos * INTERVAL '1 day')
    ELSE NULL
  END AS entregado_a_tiempo,
  (COALESCE(ev.cantidad_intentos_fallidos, 0) > 0) AS tuvo_entrega_fallida,
  COALESCE(ev.cantidad_intentos_fallidos, 0) AS cantidad_intentos_fallidos,
  (
    g.estado_actual = 'Entregado conforme'
    AND COALESCE(ev.cantidad_intentos_fallidos, 0) = 0
  ) AS entregado_primer_intento,
  COALESCE(ev.total_eventos, 0) AS total_eventos,
  COALESCE(inc.cantidad_incidencias, 0) AS cantidad_incidencias,
  COALESCE(inc.derivada_postventa, false) AS derivada_postventa,
  COALESCE(inc.incidencia_resuelta, false) AS incidencia_resuelta
FROM logistica.log_guia_despacho g
JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
JOIN logistica.log_transportista t ON t.id = g.transportista_id
JOIN logistica.log_servicio s ON s.id = g.servicio_id
JOIN logistica.log_direccion dir ON dir.id = g.direccion_id
JOIN logistica.log_comuna co ON co.id = dir.comuna_id
JOIN logistica.log_region re ON re.id = co.region_id
LEFT JOIN eventos_agg ev ON ev.guia_id = g.id
LEFT JOIN bultos_agg bu ON bu.guia_id = g.id
LEFT JOIN unidades_ot uo ON uo.ot_id = g.ot_id
LEFT JOIN incidencias_agg inc ON inc.guia_id = g.id;

-- 2. Vista de eficiencia de picking (grano: 1 fila por orden de trabajo OT)
CREATE OR REPLACE VIEW logistica.v_kpi_picking AS
WITH det_agg AS (
  SELECT
    d.ot_id,
    COUNT(*)::INTEGER AS lineas_totales,
    SUM(d.cant_solicitada)::INTEGER AS unidades_solicitadas,
    SUM(d.cant_recolectada)::INTEGER AS unidades_recolectadas,
    GREATEST(SUM(d.cant_solicitada) - SUM(d.cant_recolectada), 0)::INTEGER AS unidades_faltantes
  FROM logistica.log_ot_picking_detalle d
  GROUP BY d.ot_id
),
guia_ot AS (
  SELECT
    g.ot_id,
    MIN(g.id) AS guia_id,
    MIN(g.fecha_emision) AS fecha_emision_guia
  FROM logistica.log_guia_despacho g
  GROUP BY g.ot_id
)
SELECT
  ot.id AS ot_id,
  ot.id_pedido,
  ot.id_operador,
  ot.nombre_operador,
  ot.estado::TEXT AS estado_ot,
  (ot.id LIKE 'OT-HIST-%') AS es_carga_historica,
  ot.fecha_creacion,
  CAST(ot.fecha_creacion AS DATE) AS fecha_creacion_dia,
  TO_CHAR(ot.fecha_creacion, 'YYYY-MM') AS periodo_creacion,
  co.nombre AS comuna,
  re.nombre AS region,
  (go.guia_id IS NOT NULL) AS tiene_guia,
  go.guia_id,
  go.fecha_emision_guia,
  COALESCE(da.lineas_totales, 0) AS lineas_totales,
  COALESCE(da.unidades_solicitadas, 0) AS unidades_solicitadas,
  COALESCE(da.unidades_recolectadas, 0) AS unidades_recolectadas,
  COALESCE(da.unidades_faltantes, 0) AS unidades_faltantes,
  ROUND(
    100.0 * COALESCE(da.unidades_recolectadas, 0) / NULLIF(COALESCE(da.unidades_solicitadas, 0), 0),
    2
  ) AS fill_rate_pct
FROM logistica.log_ot_picking ot
LEFT JOIN logistica.log_direccion dir ON dir.id = ot.direccion_id
LEFT JOIN logistica.log_comuna co ON co.id = dir.comuna_id
LEFT JOIN logistica.log_region re ON re.id = co.region_id
LEFT JOIN det_agg da ON da.ot_id = ot.id
LEFT JOIN guia_ot go ON go.ot_id = ot.id;

-- 3. Vista de calidad de recepción en muelle (grano: 1 fila por acta de recepción)
CREATE OR REPLACE VIEW logistica.v_kpi_recepciones AS
WITH det_agg AS (
  SELECT
    rd.recepcion_id,
    COUNT(*)::INTEGER AS lineas_recibidas,
    SUM(rd.cantidad_esperada)::INTEGER AS unidades_esperadas,
    SUM(rd.cantidad_recibida)::INTEGER AS unidades_recibidas,
    SUM(rd.cantidad_danada)::INTEGER AS unidades_danadas,
    SUM(GREATEST(rd.cantidad_recibida - rd.cantidad_danada, 0))::INTEGER AS unidades_aptas
  FROM logistica.log_recepcion_detalle rd
  GROUP BY rd.recepcion_id
)
SELECT
  r.id AS recepcion_id,
  r.id_oc,
  r.id_proveedor,
  r.nro_guia_proveedor,
  r.id_empleado_receptor,
  r.fecha_recepcion,
  CAST(r.fecha_recepcion AS DATE) AS fecha_recepcion_dia,
  TO_CHAR(r.fecha_recepcion, 'YYYY-MM') AS periodo_recepcion,
  r.estado AS estado_recepcion,
  (UPPER(r.estado) = 'CONFORME') AS es_conforme,
  COALESCE(da.lineas_recibidas, 0) AS lineas_recibidas,
  COALESCE(da.unidades_esperadas, 0) AS unidades_esperadas,
  COALESCE(da.unidades_recibidas, 0) AS unidades_recibidas,
  COALESCE(da.unidades_danadas, 0) AS unidades_danadas,
  COALESCE(da.unidades_aptas, 0) AS unidades_aptas,
  ROUND(
    100.0 * COALESCE(da.unidades_danadas, 0) / NULLIF(COALESCE(da.unidades_recibidas, 0), 0),
    2
  ) AS tasa_dano_pct,
  ROUND(
    100.0 * COALESCE(da.unidades_aptas, 0) / NULLIF(COALESCE(da.unidades_esperadas, 0), 0),
    2
  ) AS cumplimiento_recepcion_pct
FROM logistica.log_recepcion r
LEFT JOIN det_agg da ON da.recepcion_id = r.id;

-- 4. Vista de detalle de recepciones para Pareto de motivos de daño y análisis por producto/bodega
CREATE OR REPLACE VIEW logistica.v_kpi_recepciones_detalle AS
SELECT
  rd.id AS detalle_id,
  r.id AS recepcion_id,
  r.id_oc,
  r.id_proveedor,
  r.nro_guia_proveedor,
  r.fecha_recepcion,
  CAST(r.fecha_recepcion AS DATE) AS fecha_recepcion_dia,
  TO_CHAR(r.fecha_recepcion, 'YYYY-MM') AS periodo_recepcion,
  r.estado AS estado_recepcion,
  rd.id_producto,
  rd.id_bodega,
  rd.cantidad_esperada,
  rd.cantidad_recibida,
  rd.cantidad_danada,
  GREATEST(rd.cantidad_recibida - rd.cantidad_danada, 0)::INTEGER AS cantidad_apta,
  COALESCE(NULLIF(TRIM(rd.motivo_dano), ''), 'Sin daño') AS motivo_dano
FROM logistica.log_recepcion_detalle rd
JOIN logistica.log_recepcion r ON r.id = rd.recepcion_id;

-- 5. Vista agregada mensual por transportista para validación rápida y tablas ejecutivas
CREATE OR REPLACE VIEW logistica.v_kpi_resumen_mensual AS
SELECT
  d.periodo_emision,
  d.anio_emision,
  d.mes_emision,
  d.transportista_id,
  d.transportista,
  d.es_carga_historica,
  COUNT(*)::INTEGER AS total_guias,
  COUNT(*) FILTER (WHERE d.entregado)::INTEGER AS guias_entregadas,
  COUNT(*) FILTER (WHERE d.entregado_a_tiempo IS TRUE)::INTEGER AS entregas_a_tiempo,
  COUNT(*) FILTER (WHERE d.entregado_primer_intento IS TRUE)::INTEGER AS entregas_primer_intento,
  COUNT(*) FILTER (WHERE d.tuvo_entrega_fallida IS TRUE)::INTEGER AS guias_con_falla,
  COUNT(*) FILTER (WHERE d.cobrado_por_volumen IS TRUE)::INTEGER AS guias_cobro_volumen,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE d.entregado_a_tiempo IS TRUE)
    / NULLIF(COUNT(*) FILTER (WHERE d.entregado_a_tiempo IS NOT NULL), 0),
    2
  ) AS otd_pct,
  ROUND(
    100.0 * COUNT(*) FILTER (WHERE d.entregado_primer_intento IS TRUE)
    / NULLIF(COUNT(*) FILTER (WHERE d.entregado), 0),
    2
  ) AS fadr_pct,
  ROUND(SUM(d.costo_envio), 2) AS costo_total_fletes,
  ROUND(AVG(d.costo_envio), 2) AS costo_promedio_flete,
  ROUND(AVG(d.dias_transito_real), 2) AS dias_transito_promedio,
  ROUND(AVG(d.horas_preparacion), 2) AS horas_preparacion_promedio
FROM logistica.v_kpi_despachos d
GROUP BY
  d.periodo_emision,
  d.anio_emision,
  d.mes_emision,
  d.transportista_id,
  d.transportista,
  d.es_carga_historica
ORDER BY d.periodo_emision, d.transportista;
