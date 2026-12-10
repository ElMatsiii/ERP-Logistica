-- =============================================================================
-- LesGo ERP - Módulo de Logística y Transporte (Grupo 6)
-- 007: carga histórica de 120 guías de despacho (junio a octubre 2026) para el Sprint 4
--      (requisito de 100 o más registros en una tabla crítica) y para los KPIs de Power BI.
--
-- SE APLICA A MANO EN DBEAVER, después de 004, 005 y 006, y SOLO cuando Finanzas y Ventas
-- confirmen que las guías históricas no les afectan. Orden:
--   1. Ejecutar desde BEGIN hasta el SELECT de revisión previa y revisarlo.
--   2. Ejecutar los INSERT y los SELECT de verificación (al final del archivo).
--   3. Si todo cuadra, COMMIT. Si no, ROLLBACK.
-- Para deshacer la carga: db/datos/008_borra_carga_historica.sql
--
-- Qué crea (todo identificable para poder borrarlo):
--   log_ot_picking           120 OT  OT-HIST-0001 a OT-HIST-0120, CERRADO, pedidos 900001 a 900120
--                                    (rango ficticio, no existe en Ventas), operador #23 Maximo Sazo
--   log_ot_picking_detalle   160     1 o 2 líneas por OT (productos de los detalles actuales)
--   log_guia_despacho        120     GD-HIST-0001 a GD-HIST-0120, seguimiento HIST-<CHX|STK|BLU>-0001...
--   log_bulto                120     1 por guía
--   log_bulto_detalle        160     1 por línea de la OT
--   log_evento_tracking      510     responsable "Carga histórica Sprint 4", id_empleado_responsable NULL,
--                                    observación con el prefijo [Carga histórica Sprint 4]
--   log_incidencia           0       ninguna (Postventa no recibe nada)
--
-- Distribución (para que los KPIs muestren diferencias):
--   Meses: junio 18, julio 24, agosto 31, septiembre 29, 1 al 15 de octubre 18
--          (todas antes de la primera guía real, del 16 de octubre).
--   Transportistas y comunas con reparto desigual (ver la lista "pares" y sus pesos).
--   15 guías (12,5 %) con un intento fallido: Entrega Fallida, reintento En tránsito y
--   Entregado conforme. Todas terminan en Entregado conforme, un estado terminal: no se pueden
--   derivar a Postventa ni reintentar con Inventario.
--   Atrasadas (entrega después del plazo del servicio): las 15 con intento fallido más las del
--   atraso extra. El resto se entrega dentro de dias_transito_comprometidos.
--
-- Valores reproducibles: no usa random(). Todo sale de aritmética sobre el número de guía n,
-- así que el resultado es siempre el mismo.
-- Costos: se calculan con la tarifa vigente de cada servicio y comuna, con la misma fórmula que
-- la app (cubicacion.ts). No hay tarifas históricas, así que junio a septiembre usan precios actuales.
-- Solo escribe en el esquema logistica. De rrhh no lee nada (el operador #23 se valida con la FK).
-- =============================================================================

BEGIN;

-- 1. Revisión previa: la carga no debe existir y los pares deben seguir siendo válidos
SELECT 'guías históricas ya cargadas' AS revision, count(*)::text AS valor
FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%'
UNION ALL
SELECT 'OT históricas ya cargadas', count(*)::text
FROM logistica.log_ot_picking WHERE id LIKE 'OT-HIST-%'
UNION ALL
SELECT 'pares dirección-servicio válidos (deben ser 11)', count(*)::text
FROM (VALUES (5,1),(1,1),(6,1),(5,4),(1,4),(7,1),(2,1),(5,7),(1,7),(4,4),(3,1)) AS par(direccion_id, servicio_id)
JOIN logistica.log_direccion d ON d.id = par.direccion_id AND d.activa
JOIN logistica.log_servicio s ON s.id = par.servicio_id AND s.activo
WHERE EXISTS (SELECT 1 FROM logistica.log_cobertura c WHERE c.servicio_id = s.id AND c.comuna_id = d.comuna_id AND c.vigente)
  AND EXISTS (SELECT 1 FROM logistica.log_tarifa t WHERE t.servicio_id = s.id AND t.comuna_id = d.comuna_id)
UNION ALL
SELECT 'productos disponibles para las líneas', count(DISTINCT id_producto)::text
FROM logistica.log_ot_picking_detalle WHERE ot_id NOT LIKE 'OT-HIST-%';

-- 2. Plan de la carga (tabla temporal: solo existe dentro de esta transacción)
CREATE TEMP TABLE carga_hist_plan ON COMMIT DROP AS
WITH meses (mes, inicio, dias, cantidad) AS (
  VALUES (1, TIMESTAMP '2026-06-01 00:00', 30, 18),
         (2, TIMESTAMP '2026-07-01 00:00', 31, 24),
         (3, TIMESTAMP '2026-08-01 00:00', 31, 31),
         (4, TIMESTAMP '2026-09-01 00:00', 30, 29),
         (5, TIMESTAMP '2026-10-01 00:00', 15, 18)
),
numeradas AS (
  SELECT row_number() OVER (ORDER BY m.mes, i) AS n, m.inicio, m.dias, m.cantidad, i
  FROM meses m
  CROSS JOIN LATERAL generate_series(1, m.cantidad) AS i
),
-- Pares dirección-servicio con cobertura vigente y tarifa, y cuántas guías recibe cada uno (suman 120)
pares (orden, direccion_id, servicio_id, peso) AS (
  VALUES (1, 5, 1, 20),   -- Santiago Centro, Chilexpress
         (2, 1, 1, 16),   -- La Serena, Chilexpress
         (3, 6, 1, 14),   -- Las Condes, Chilexpress
         (4, 5, 4, 12),   -- Santiago Centro, Starken
         (5, 1, 4, 11),   -- La Serena, Starken
         (6, 7, 1, 10),   -- Maipú, Chilexpress
         (7, 2, 1, 9),    -- Coquimbo, Chilexpress
         (8, 5, 7, 9),    -- Santiago Centro, Blue Express
         (9, 1, 7, 8),    -- La Serena, Blue Express
         (10, 4, 4, 6),   -- Ovalle, Starken
         (11, 3, 1, 5)    -- Vicuña, Chilexpress
),
cupos AS (
  SELECT row_number() OVER (ORDER BY p.orden, k) AS cupo, p.direccion_id, p.servicio_id
  FROM pares p
  CROSS JOIN LATERAL generate_series(1, p.peso) AS k
),
base AS (
  SELECT g.n,
         g.inicio
           + ((g.i - 1) * g.dias / g.cantidad) * INTERVAL '1 day'
           + (9 + (g.n * 7) % 9) * INTERVAL '1 hour'
           + ((g.n * 13) % 60) * INTERVAL '1 minute' AS fecha_emision,
         c.direccion_id,
         c.servicio_id,
         ((g.n * 29) % 120) < 15 AS con_fallida,
         ((g.n * 53) % 120) < 8 AS atraso_extra
  FROM numeradas g
  -- Permutación fija de los 120 cupos (37 y 120 son primos entre sí): reparte los pares en el tiempo
  JOIN cupos c ON c.cupo = ((g.n - 1) * 37) % 120 + 1
),
medidas AS (
  SELECT b.*,
         d.cliente_id, d.cliente_nombre, d.cliente_rut, co.nombre AS comuna,
         s.dias_transito_comprometidos AS dias_plazo,
         tr.id AS transportista_id, tr.nombre AS transportista, tr.factor_volumetrico_default AS factor,
         CASE WHEN upper(tr.nombre) LIKE '%CHILE%' THEN 'CHX'
              WHEN upper(tr.nombre) LIKE '%STARKEN%' THEN 'STK'
              WHEN upper(tr.nombre) LIKE '%BLUE%' THEN 'BLU'
              ELSE 'LES' END AS prefijo,
         t.peso_hasta_kg, t.precio_base, t.precio_kg_adicional,
         (40 + (b.n * 7) % 31)::numeric AS largo_cm,
         (15 + (b.n * 3) % 21)::numeric AS alto_cm,
         (30 + (b.n * 5) % 26)::numeric AS ancho_cm,
         round(2.5 + ((b.n * 11) % 70) / 10.0, 2) AS peso_real_kg
  FROM base b
  JOIN logistica.log_direccion d ON d.id = b.direccion_id
  JOIN logistica.log_comuna co ON co.id = d.comuna_id
  JOIN logistica.log_servicio s ON s.id = b.servicio_id
  JOIN logistica.log_transportista tr ON tr.id = s.transportista_id
  CROSS JOIN LATERAL (
    SELECT t.peso_hasta_kg, t.precio_base, t.precio_kg_adicional
    FROM logistica.log_tarifa t
    WHERE t.servicio_id = s.id AND t.comuna_id = d.comuna_id
    ORDER BY t.peso_hasta_kg DESC
    LIMIT 1
  ) t
),
pesos AS (
  SELECT m.*,
         round(m.largo_cm * m.alto_cm * m.ancho_cm / m.factor, 2) AS peso_volumetrico_kg
  FROM medidas m
),
calculo AS (
  SELECT p.*,
         greatest(p.peso_real_kg, p.peso_volumetrico_kg) AS peso_cobrado_kg,
         p.fecha_emision + (2 + p.n % 5) * INTERVAL '1 hour' AS fecha_despacho
  FROM pesos p
)
SELECT c.n,
       'OT-HIST-' || lpad(c.n::text, 4, '0') AS ot_id,
       'GD-HIST-' || lpad(c.n::text, 4, '0') AS guia_id,
       'HIST-' || c.prefijo || '-' || lpad(c.n::text, 4, '0') AS num_seguimiento,
       900000 + c.n AS id_pedido,
       c.direccion_id, c.servicio_id, c.transportista_id, c.transportista, c.comuna,
       c.cliente_id, c.cliente_nombre, c.cliente_rut,
       c.dias_plazo, c.factor,
       c.largo_cm, c.alto_cm, c.ancho_cm, c.peso_real_kg, c.peso_volumetrico_kg, c.peso_cobrado_kg,
       -- Misma fórmula que calcularCostoEnvio (cubicacion.ts)
       CASE WHEN c.peso_cobrado_kg <= c.peso_hasta_kg THEN c.precio_base
            ELSE round(c.precio_base + ceil(c.peso_cobrado_kg - c.peso_hasta_kg) * c.precio_kg_adicional)
       END AS costo_envio,
       c.con_fallida,
       (c.con_fallida OR c.atraso_extra) AS atrasada,
       c.fecha_emision - (4 + c.n % 20) * INTERVAL '1 hour' AS fecha_creacion_ot,
       c.fecha_emision,
       c.fecha_despacho,
       c.fecha_despacho + (3 + c.n % 4) * INTERVAL '1 hour' AS fecha_en_transito,
       -- Intento fallido justo antes de vencer el plazo, reintento 14 horas después
       c.fecha_despacho + (c.dias_plazo * 24 - 1) * INTERVAL '1 hour' AS fecha_fallida,
       c.fecha_despacho + (c.dias_plazo * 24 + 13) * INTERVAL '1 hour' AS fecha_reintento,
       CASE
         WHEN c.con_fallida THEN c.fecha_despacho + (c.dias_plazo * 24 + 19 + c.n % 9) * INTERVAL '1 hour'
         WHEN c.atraso_extra THEN c.fecha_despacho + (c.dias_plazo * 24 + 6 + (c.n * 17) % 43) * INTERVAL '1 hour'
         ELSE c.fecha_despacho + (c.dias_plazo * 24 - 2 - c.n % 6) * INTERVAL '1 hour'
       END AS fecha_entrega
FROM calculo c;

-- 3. OT (CERRADO, todo recolectado). Operador #23: real y activo (FK hacia rrhh.empleado)
INSERT INTO logistica.log_ot_picking
  (id, id_pedido, id_operador, nombre_operador, estado, fecha_creacion, cliente_id, cliente_nombre, cliente_rut, direccion_id)
SELECT p.ot_id, p.id_pedido, 23, 'Maximo Sazo', 'CERRADO', p.fecha_creacion_ot,
       p.cliente_id, p.cliente_nombre, p.cliente_rut, p.direccion_id
FROM carga_hist_plan p
WHERE NOT EXISTS (SELECT 1 FROM logistica.log_ot_picking ot WHERE ot.id = p.ot_id)
ORDER BY p.n;

-- 4. Líneas de las OT: 2 líneas cuando n es múltiplo de 3, si no 1. Productos de los detalles actuales
INSERT INTO logistica.log_ot_picking_detalle
  (ot_id, id_producto, sku, nombre_producto, cant_solicitada, cant_recolectada)
SELECT p.ot_id, pr.id_producto, pr.sku, pr.nombre_producto,
       1 + (p.n + l.linea) % 2, 1 + (p.n + l.linea) % 2
FROM carga_hist_plan p
CROSS JOIN LATERAL generate_series(1, CASE WHEN p.n % 3 = 0 THEN 2 ELSE 1 END) AS l(linea)
JOIN (
  SELECT row_number() OVER (ORDER BY id_producto) AS idx, count(*) OVER () AS total, id_producto, sku, nombre_producto
  FROM (
    SELECT DISTINCT ON (id_producto) id_producto, sku, nombre_producto
    FROM logistica.log_ot_picking_detalle
    WHERE ot_id NOT LIKE 'OT-HIST-%'
    ORDER BY id_producto, id
  ) productos
) pr ON pr.idx = (p.n * 5 + l.linea * 7) % pr.total + 1
WHERE NOT EXISTS (SELECT 1 FROM logistica.log_ot_picking_detalle d WHERE d.ot_id = p.ot_id)
ORDER BY p.n, l.linea;

-- 5. Guías: estado final Entregado conforme
INSERT INTO logistica.log_guia_despacho
  (id, ot_id, transportista_id, servicio_id, direccion_id, num_seguimiento, factor_volumetrico_aplicado,
   peso_real_total_kg, peso_volumetrico_total_kg, costo_envio, estado_actual, fecha_emision)
SELECT p.guia_id, p.ot_id, p.transportista_id, p.servicio_id, p.direccion_id, p.num_seguimiento, p.factor,
       p.peso_real_kg, p.peso_volumetrico_kg, p.costo_envio, 'Entregado conforme', p.fecha_emision
FROM carga_hist_plan p
WHERE NOT EXISTS (SELECT 1 FROM logistica.log_guia_despacho g WHERE g.id = p.guia_id)
ORDER BY p.n;

-- 6. Un bulto por guía
INSERT INTO logistica.log_bulto
  (guia_id, largo_cm, alto_cm, ancho_cm, peso_real_kg, peso_volumetrico_kg)
SELECT p.guia_id, p.largo_cm, p.alto_cm, p.ancho_cm, p.peso_real_kg, p.peso_volumetrico_kg
FROM carga_hist_plan p
WHERE NOT EXISTS (SELECT 1 FROM logistica.log_bulto b WHERE b.guia_id = p.guia_id)
ORDER BY p.n;

-- 7. Contenido de cada bulto: todas las líneas de su OT
INSERT INTO logistica.log_bulto_detalle (bulto_id, ot_detalle_id, cantidad)
SELECT b.id, d.id, d.cant_recolectada
FROM carga_hist_plan p
JOIN logistica.log_bulto b ON b.guia_id = p.guia_id
JOIN logistica.log_ot_picking_detalle d ON d.ot_id = p.ot_id
WHERE NOT EXISTS (SELECT 1 FROM logistica.log_bulto_detalle bd WHERE bd.bulto_id = b.id)
ORDER BY p.n, d.id;

-- 8. Bitácora: 4 eventos por guía, o 6 con el intento fallido y su reintento
INSERT INTO logistica.log_evento_tracking
  (guia_id, estado, fecha_hora, usuario_responsable, observacion, id_empleado_responsable)
SELECT p.guia_id, e.estado, e.fecha_hora, 'Carga histórica Sprint 4',
       '[Carga histórica Sprint 4] ' || e.texto, NULL
FROM carga_hist_plan p
CROSS JOIN LATERAL (VALUES
  (1, 'Preparado', p.fecha_emision, 'Guía emitida y egreso de stock confirmado.', true),
  (2, 'Despachado', p.fecha_despacho, 'Retirado por ' || p.transportista || '.', true),
  (3, 'En tránsito', p.fecha_en_transito, 'En ruta hacia ' || p.comuna || '.', true),
  (4, 'Entrega Fallida', p.fecha_fallida, 'Primer intento fallido: destinatario ausente.', p.con_fallida),
  (5, 'En tránsito', p.fecha_reintento, 'Reintento de entrega programado.', p.con_fallida),
  (6, 'Entregado conforme', p.fecha_entrega, 'Entrega recibida conforme.', true)
) AS e(orden, estado, fecha_hora, texto, incluir)
WHERE e.incluir
  AND NOT EXISTS (SELECT 1 FROM logistica.log_evento_tracking ev WHERE ev.guia_id = p.guia_id)
ORDER BY p.n, e.orden;

-- 9. Verificación (antes del COMMIT)
-- 9a. Filas cargadas por tabla. Esperado: 120, 160, 120, 120, 160, 510 y 0
SELECT 'log_ot_picking' AS tabla, count(*) AS filas FROM logistica.log_ot_picking WHERE id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_ot_picking_detalle', count(*) FROM logistica.log_ot_picking_detalle WHERE ot_id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_guia_despacho', count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto', count(*) FROM logistica.log_bulto WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto_detalle', count(*) FROM logistica.log_bulto_detalle bd JOIN logistica.log_bulto b ON b.id = bd.bulto_id WHERE b.guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_evento_tracking', count(*) FROM logistica.log_evento_tracking WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_incidencia', count(*) FROM logistica.log_incidencia WHERE guia_id LIKE 'GD-HIST-%';

-- 9b. Guías por mes, transportista y cumplimiento del plazo (entrega respecto del despacho)
SELECT to_char(g.fecha_emision, 'YYYY-MM') AS mes,
       t.nombre AS transportista,
       count(*) AS guias,
       count(*) FILTER (WHERE ent.fecha_hora - des.fecha_hora <= s.dias_transito_comprometidos * INTERVAL '1 day') AS a_tiempo,
       count(*) FILTER (WHERE EXISTS (SELECT 1 FROM logistica.log_evento_tracking f WHERE f.guia_id = g.id AND f.estado = 'Entrega Fallida')) AS con_intento_fallido,
       round(avg(g.costo_envio)) AS costo_promedio
FROM logistica.log_guia_despacho g
JOIN logistica.log_transportista t ON t.id = g.transportista_id
JOIN logistica.log_servicio s ON s.id = g.servicio_id
JOIN logistica.log_evento_tracking des ON des.guia_id = g.id AND des.estado = 'Despachado'
JOIN logistica.log_evento_tracking ent ON ent.guia_id = g.id AND ent.estado = 'Entregado conforme'
WHERE g.id LIKE 'GD-HIST-%'
GROUP BY ROLLUP (1, 2)
ORDER BY 1 NULLS LAST, 2 NULLS LAST;

-- 9c. Todas las guías cargadas terminan en Entregado conforme (esperado: una sola fila con 120)
SELECT estado_actual, count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%' GROUP BY 1;

COMMIT;
