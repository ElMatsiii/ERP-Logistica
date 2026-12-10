-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- Consultas de los KPIs para Power BI (Sprint 4)
--
-- SOLO LECTURA: todas son SELECT sobre el esquema logistica. No crean vistas ni tablas en la BD.
-- Uso en Power BI: Obtener datos > PostgreSQL > Opciones avanzadas > "Instrucción SQL",
-- una consulta por tabla del modelo (cada bloque numerado es una consulta independiente).
--
-- Criterios comunes:
--   - Incluyen las guías reales y las históricas (GD-HIST-%, db/datos/007). Para ver solo las
--     reales, agregar  AND g.id NOT LIKE 'GD-HIST-%'  en el WHERE.
--   - No filtran fechas: el rango se elige en Power BI con segmentaciones por mes o semana.
--   - Despacho = primer evento "Despachado" de la guía. Entrega = último "Entregado conforme".
--   - Entrega a tiempo: de despacho a entrega en no más de dias_transito_comprometidos del servicio.
--   - Entrega al primer intento: entregada sin ningún evento "Entrega Fallida".
--   - Los KPIs de entrega solo cuentan guías entregadas. Las que siguen en curso no suman ni restan.
--   - Tiempo de preparación: de la creación de la OT a la emisión de la guía. Queda nulo si la guía
--     tiene fecha anterior a su OT (pasa en guías de prueba del seed, GD-52301 a GD-52308).
--   - Cobrado por peso volumétrico: el peso volumétrico de la guía supera al peso real.
--   - Los porcentajes van de 0 a 100, con un decimal.
--
-- Vista táctica (coordinación, semana a semana):
--   T1. Cumplimiento de entrega por semana, transportista y servicio
--   T2. Tiempo de preparación por semana (creación de la OT a emisión y a despacho)
--   T3. Productos más despachados por mes
--   T4. Detalle por guía (tabla base para filtrar y profundizar)
-- Vista estratégica (gerencia, mes a mes):
--   E1. Volumen y costo mensual por transportista
--   E2. Volumen por región y comuna
--   E3. Costo y cobro por peso volumétrico por mes y transportista
--   E4. Tendencia mensual de cumplimiento por transportista
-- =============================================================================


-- =============================================================================
-- VISTA TÁCTICA
-- =============================================================================

-- T1. Cumplimiento de entrega por semana, transportista y servicio
--     KPIs: entregas a tiempo, entrega al primer intento, horas de despacho a entrega
WITH hitos AS (
  SELECT e.guia_id,
         min(e.fecha_hora) FILTER (WHERE e.estado = 'Despachado') AS fecha_despacho,
         max(e.fecha_hora) FILTER (WHERE e.estado = 'Entregado conforme') AS fecha_entrega,
         count(*) FILTER (WHERE e.estado = 'Entrega Fallida') AS intentos_fallidos
  FROM logistica.log_evento_tracking e
  GROUP BY e.guia_id
),
entregas AS (
  SELECT g.id,
         date_trunc('week', h.fecha_despacho)::date AS semana,
         t.nombre AS transportista,
         s.nombre AS servicio,
         s.dias_transito_comprometidos,
         extract(epoch FROM h.fecha_entrega - h.fecha_despacho) / 3600 AS horas_despacho_entrega,
         (h.fecha_entrega - h.fecha_despacho) <= s.dias_transito_comprometidos * INTERVAL '1 day' AS a_tiempo,
         h.intentos_fallidos = 0 AS primer_intento
  FROM logistica.log_guia_despacho g
  JOIN hitos h ON h.guia_id = g.id
  JOIN logistica.log_transportista t ON t.id = g.transportista_id
  JOIN logistica.log_servicio s ON s.id = g.servicio_id
  WHERE h.fecha_despacho IS NOT NULL
    AND h.fecha_entrega IS NOT NULL
)
SELECT semana,
       transportista,
       servicio,
       dias_transito_comprometidos AS plazo_dias,
       count(*) AS guias_entregadas,
       count(*) FILTER (WHERE a_tiempo) AS entregas_a_tiempo,
       round(100.0 * count(*) FILTER (WHERE a_tiempo) / count(*), 1) AS pct_a_tiempo,
       count(*) FILTER (WHERE primer_intento) AS entregas_primer_intento,
       round(100.0 * count(*) FILTER (WHERE primer_intento) / count(*), 1) AS pct_primer_intento,
       round(avg(horas_despacho_entrega)::numeric, 1) AS horas_promedio_despacho_entrega,
       round(max(horas_despacho_entrega)::numeric, 1) AS horas_maximo_despacho_entrega
FROM entregas
GROUP BY semana, transportista, servicio, dias_transito_comprometidos
ORDER BY semana, transportista, servicio;


-- T2. Tiempo de preparación por semana
--     De la creación de la OT a la emisión de la guía, y de la emisión al retiro del transportista
WITH preparacion AS (
  SELECT g.id,
         date_trunc('week', g.fecha_emision)::date AS semana,
         CASE WHEN g.fecha_emision >= ot.fecha_creacion
              THEN extract(epoch FROM g.fecha_emision - ot.fecha_creacion) / 3600
         END AS horas_ot_a_emision,
         extract(epoch FROM des.fecha_despacho - g.fecha_emision) / 3600 AS horas_emision_a_despacho
  FROM logistica.log_guia_despacho g
  JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
  LEFT JOIN LATERAL (
    SELECT min(e.fecha_hora) AS fecha_despacho
    FROM logistica.log_evento_tracking e
    WHERE e.guia_id = g.id AND e.estado = 'Despachado'
  ) des ON true
)
SELECT semana,
       count(*) AS guias_emitidas,
       count(horas_ot_a_emision) AS guias_con_tiempo_preparacion,
       round(avg(horas_ot_a_emision)::numeric, 1) AS horas_promedio_ot_a_emision,
       round(max(horas_ot_a_emision)::numeric, 1) AS horas_maximo_ot_a_emision,
       count(horas_emision_a_despacho) AS guias_despachadas,
       round(avg(horas_emision_a_despacho)::numeric, 1) AS horas_promedio_emision_a_despacho
FROM preparacion
GROUP BY semana
ORDER BY semana;


-- T3. Productos más despachados por mes
--     Unidades que salieron en bultos de guías emitidas (no cuenta OT sin guía)
WITH despachado AS (
  SELECT date_trunc('month', g.fecha_emision)::date AS mes,
         d.id_producto,
         d.sku,
         d.nombre_producto,
         sum(bd.cantidad) AS unidades,
         count(DISTINCT g.id) AS guias
  FROM logistica.log_guia_despacho g
  JOIN logistica.log_bulto b ON b.guia_id = g.id
  JOIN logistica.log_bulto_detalle bd ON bd.bulto_id = b.id
  JOIN logistica.log_ot_picking_detalle d ON d.id = bd.ot_detalle_id
  GROUP BY 1, d.id_producto, d.sku, d.nombre_producto
)
SELECT mes,
       dense_rank() OVER (PARTITION BY mes ORDER BY unidades DESC) AS ranking_mes,
       id_producto,
       sku,
       nombre_producto,
       unidades,
       guias
FROM despachado
ORDER BY mes, ranking_mes, sku;


-- T4. Detalle por guía (una fila por guía)
--     Tabla base para segmentar por cualquier campo y profundizar desde los gráficos
WITH hitos AS (
  SELECT e.guia_id,
         min(e.fecha_hora) FILTER (WHERE e.estado = 'Despachado') AS fecha_despacho,
         max(e.fecha_hora) FILTER (WHERE e.estado = 'Entregado conforme') AS fecha_entrega,
         count(*) FILTER (WHERE e.estado = 'Entrega Fallida') AS intentos_fallidos
  FROM logistica.log_evento_tracking e
  GROUP BY e.guia_id
)
SELECT g.id AS guia,
       g.ot_id AS ot,
       g.num_seguimiento,
       g.id LIKE 'GD-HIST-%' AS es_historica,
       g.estado_actual,
       g.fecha_emision,
       date_trunc('month', g.fecha_emision)::date AS mes,
       date_trunc('week', g.fecha_emision)::date AS semana,
       t.nombre AS transportista,
       s.nombre AS servicio,
       s.dias_transito_comprometidos AS plazo_dias,
       r.nombre AS region,
       co.nombre AS comuna,
       g.peso_real_total_kg,
       g.peso_volumetrico_total_kg,
       greatest(g.peso_real_total_kg, g.peso_volumetrico_total_kg) AS peso_cobrado_kg,
       g.peso_volumetrico_total_kg > g.peso_real_total_kg AS cobrado_por_volumetrico,
       g.costo_envio,
       CASE WHEN g.fecha_emision >= ot.fecha_creacion
            THEN round((extract(epoch FROM g.fecha_emision - ot.fecha_creacion) / 3600)::numeric, 1)
       END AS horas_ot_a_emision,
       h.fecha_despacho,
       h.fecha_entrega,
       round((extract(epoch FROM h.fecha_entrega - h.fecha_despacho) / 3600)::numeric, 1) AS horas_despacho_entrega,
       CASE WHEN h.fecha_entrega IS NULL OR h.fecha_despacho IS NULL THEN NULL
            ELSE (h.fecha_entrega - h.fecha_despacho) <= s.dias_transito_comprometidos * INTERVAL '1 day'
       END AS a_tiempo,
       CASE WHEN h.fecha_entrega IS NULL THEN NULL
            ELSE coalesce(h.intentos_fallidos, 0) = 0
       END AS primer_intento
FROM logistica.log_guia_despacho g
JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
JOIN logistica.log_transportista t ON t.id = g.transportista_id
JOIN logistica.log_servicio s ON s.id = g.servicio_id
JOIN logistica.log_direccion d ON d.id = g.direccion_id
JOIN logistica.log_comuna co ON co.id = d.comuna_id
JOIN logistica.log_region r ON r.id = co.region_id
LEFT JOIN hitos h ON h.guia_id = g.id
ORDER BY g.fecha_emision, g.id;


-- =============================================================================
-- VISTA ESTRATÉGICA
-- =============================================================================

-- E1. Volumen y costo mensual por transportista
--     KPIs: volumen mensual, costo promedio y participación de cada transportista en el mes
SELECT date_trunc('month', g.fecha_emision)::date AS mes,
       t.nombre AS transportista,
       count(*) AS guias,
       round(100.0 * count(*) / sum(count(*)) OVER (PARTITION BY date_trunc('month', g.fecha_emision)), 1) AS pct_guias_del_mes,
       sum(g.costo_envio) AS costo_total,
       round(avg(g.costo_envio)) AS costo_promedio
FROM logistica.log_guia_despacho g
JOIN logistica.log_transportista t ON t.id = g.transportista_id
GROUP BY date_trunc('month', g.fecha_emision), t.nombre
ORDER BY mes, transportista;


-- E2. Volumen por región y comuna
--     KPIs: volumen por destino, costo promedio y entregas a tiempo por comuna
WITH hitos AS (
  SELECT e.guia_id,
         min(e.fecha_hora) FILTER (WHERE e.estado = 'Despachado') AS fecha_despacho,
         max(e.fecha_hora) FILTER (WHERE e.estado = 'Entregado conforme') AS fecha_entrega
  FROM logistica.log_evento_tracking e
  GROUP BY e.guia_id
)
SELECT date_trunc('month', g.fecha_emision)::date AS mes,
       r.nombre AS region,
       co.nombre AS comuna,
       count(*) AS guias,
       round(avg(g.costo_envio)) AS costo_promedio,
       count(*) FILTER (WHERE h.fecha_entrega IS NOT NULL AND h.fecha_despacho IS NOT NULL) AS guias_entregadas,
       round(100.0 * count(*) FILTER (WHERE h.fecha_entrega - h.fecha_despacho <= s.dias_transito_comprometidos * INTERVAL '1 day')
             / nullif(count(*) FILTER (WHERE h.fecha_entrega IS NOT NULL AND h.fecha_despacho IS NOT NULL), 0), 1) AS pct_a_tiempo
FROM logistica.log_guia_despacho g
JOIN logistica.log_servicio s ON s.id = g.servicio_id
JOIN logistica.log_direccion d ON d.id = g.direccion_id
JOIN logistica.log_comuna co ON co.id = d.comuna_id
JOIN logistica.log_region r ON r.id = co.region_id
LEFT JOIN hitos h ON h.guia_id = g.id
GROUP BY 1, r.nombre, co.nombre
ORDER BY mes, region, comuna;


-- E3. Costo y cobro por peso volumétrico por mes y transportista
--     KPIs: costo promedio, % de guías cobradas por peso volumétrico, kilos cobrados de más
SELECT date_trunc('month', g.fecha_emision)::date AS mes,
       t.nombre AS transportista,
       count(*) AS guias,
       round(avg(g.costo_envio)) AS costo_promedio,
       count(*) FILTER (WHERE g.peso_volumetrico_total_kg > g.peso_real_total_kg) AS guias_cobradas_por_volumetrico,
       round(100.0 * count(*) FILTER (WHERE g.peso_volumetrico_total_kg > g.peso_real_total_kg) / count(*), 1) AS pct_cobrado_por_volumetrico,
       round(avg(g.peso_real_total_kg), 2) AS peso_real_promedio_kg,
       round(avg(greatest(g.peso_real_total_kg, g.peso_volumetrico_total_kg)), 2) AS peso_cobrado_promedio_kg,
       sum(greatest(g.peso_volumetrico_total_kg - g.peso_real_total_kg, 0)) AS kg_extra_por_volumetrico
FROM logistica.log_guia_despacho g
JOIN logistica.log_transportista t ON t.id = g.transportista_id
GROUP BY 1, t.nombre
ORDER BY mes, transportista;


-- E4. Tendencia mensual de cumplimiento por transportista
--     KPIs: entregas a tiempo, entrega al primer intento y horas de despacho a entrega, mes a mes
WITH hitos AS (
  SELECT e.guia_id,
         min(e.fecha_hora) FILTER (WHERE e.estado = 'Despachado') AS fecha_despacho,
         max(e.fecha_hora) FILTER (WHERE e.estado = 'Entregado conforme') AS fecha_entrega,
         count(*) FILTER (WHERE e.estado = 'Entrega Fallida') AS intentos_fallidos
  FROM logistica.log_evento_tracking e
  GROUP BY e.guia_id
),
entregas AS (
  SELECT date_trunc('month', h.fecha_despacho)::date AS mes,
         t.nombre AS transportista,
         extract(epoch FROM h.fecha_entrega - h.fecha_despacho) / 3600 AS horas_despacho_entrega,
         (h.fecha_entrega - h.fecha_despacho) <= s.dias_transito_comprometidos * INTERVAL '1 day' AS a_tiempo,
         h.intentos_fallidos = 0 AS primer_intento
  FROM logistica.log_guia_despacho g
  JOIN hitos h ON h.guia_id = g.id
  JOIN logistica.log_transportista t ON t.id = g.transportista_id
  JOIN logistica.log_servicio s ON s.id = g.servicio_id
  WHERE h.fecha_despacho IS NOT NULL
    AND h.fecha_entrega IS NOT NULL
)
SELECT mes,
       transportista,
       count(*) AS guias_entregadas,
       round(100.0 * count(*) FILTER (WHERE a_tiempo) / count(*), 1) AS pct_a_tiempo,
       round(100.0 * count(*) FILTER (WHERE primer_intento) / count(*), 1) AS pct_primer_intento,
       round(avg(horas_despacho_entrega)::numeric, 1) AS horas_promedio_despacho_entrega
FROM entregas
GROUP BY mes, transportista
ORDER BY mes, transportista;
