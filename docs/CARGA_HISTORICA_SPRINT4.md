# Carga histórica de guías de despacho (Sprint 4)

**Módulo:** Logística y Transporte (Grupo 6) · **Aplicada en:** BD del curso en Neon, 09-12-2026 · **Scripts:** `db/datos/007_carga_historica_guias.sql` (carga) y `db/datos/008_borra_carga_historica.sql` (borrado)

## Requisito

El Sprint 4 pide al menos 100 registros en una tabla crítica del módulo. La tabla crítica de Logística es `log_guia_despacho`. Antes de la carga tenía 15 guías reales, emitidas desde la app a partir del 16 de octubre. El 007 agrega 120 guías históricas de junio al 15 de octubre de 2026. Con ellas, la tabla supera el mínimo y los KPIs de Power BI tienen meses suficientes para comparar.

## Qué se cargó

Todo lo cargado se puede identificar (y borrar) por su prefijo:

| Tabla | Filas | Identificación |
|---|---|---|
| `log_ot_picking` | 120 | `OT-HIST-0001` a `OT-HIST-0120`, estado `CERRADO`, pedidos 900001 a 900120 (rango ficticio, no existe en Ventas), operador #23 Maximo Sazo |
| `log_ot_picking_detalle` | 160 | 1 o 2 líneas por OT, con productos que ya estaban en las OT reales |
| `log_guia_despacho` | 120 | `GD-HIST-0001` a `GD-HIST-0120`, seguimiento `HIST-<CHX\|STK\|BLU>-NNNN` |
| `log_bulto` | 120 | 1 por guía |
| `log_bulto_detalle` | 160 | 1 por línea de la OT |
| `log_evento_tracking` | 510 | Responsable "Carga histórica Sprint 4", `id_empleado_responsable` nulo y observación con el prefijo `[Carga histórica Sprint 4]` |
| `log_incidencia` | 0 | Ninguna: Postventa no recibe nada |

**Cómo se distribuyen los datos** (para que los KPIs muestren diferencias):

- **Por mes:** junio 18, julio 24, agosto 31, septiembre 29 y del 1 al 15 de octubre 18.
- **Por transportista y comuna:** reparto desigual entre Chilexpress, Starken y Blue Express, en 7 comunas de las regiones Metropolitana y de Coquimbo.
- **Intentos fallidos:** 15 guías (12,5 %) tienen un intento fallido antes de la entrega: Entrega Fallida, luego un reintento En tránsito y al final Entregado conforme.
- **Atrasos:** 21 guías (17,5 %) se entregan después del plazo del servicio.
- **Estado final:** todas las guías terminan en "Entregado conforme". Es un estado terminal, así que ninguna se puede derivar a Postventa ni reintentar con Inventario.
- **Costos:** se calculan con la tarifa vigente de cada servicio y comuna, con la misma fórmula que la app (`cubicacion.ts`). No hay tarifas históricas, así que de junio a septiembre se usan los precios actuales.
- **Reproducible:** el script no usa `random()`. Cada vez que se aplica produce exactamente los mismos datos.

El 007 solo escribe en el esquema `logistica` y no lee ni escribe en `rrhh`. El operador #23 queda validado por la FK hacia `rrhh.empleado`.

## Cómo se aplicó

A mano en DBeaver, después de 004, 005 y 006, dentro de una transacción:

1. Se ejecutó el `SELECT` de revisión previa (sección 1 del script) y se revisó: no había carga previa y los 11 pares dirección-servicio eran válidos.
2. Se ejecutaron los `INSERT` y los `SELECT` de verificación (secciones 9a a 9c).
3. Los resultados cuadraron con lo esperado y se hizo `COMMIT`.

Para deshacer la carga se usa `008_borra_carga_historica.sql`. Borra las guías `GD-HIST-%` (sus bultos y eventos caen en cascada) y luego las OT `OT-HIST-%`. No toca los datos reales.

## Consulta de verificación

Se ejecuta en DBeaver. Solo lee.

```sql
-- Filas cargadas por la carga histórica (esperado: 120, 160, 120, 120, 160, 510 y 0)
SELECT 'log_ot_picking' AS tabla, count(*) AS filas FROM logistica.log_ot_picking WHERE id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_ot_picking_detalle', count(*) FROM logistica.log_ot_picking_detalle WHERE ot_id LIKE 'OT-HIST-%'
UNION ALL SELECT 'log_guia_despacho', count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto', count(*) FROM logistica.log_bulto WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_bulto_detalle', count(*) FROM logistica.log_bulto_detalle bd JOIN logistica.log_bulto b ON b.id = bd.bulto_id WHERE b.guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_evento_tracking', count(*) FROM logistica.log_evento_tracking WHERE guia_id LIKE 'GD-HIST-%'
UNION ALL SELECT 'log_incidencia', count(*) FROM logistica.log_incidencia WHERE guia_id LIKE 'GD-HIST-%';

-- Totales de las tablas críticas (reales más históricos)
SELECT 'guías' AS tabla, count(*) AS filas FROM logistica.log_guia_despacho
UNION ALL SELECT 'OT', count(*) FROM logistica.log_ot_picking
UNION ALL SELECT 'eventos de tracking', count(*) FROM logistica.log_evento_tracking;

-- Estado final de las guías históricas (esperado: una sola fila, Entregado conforme con 120)
SELECT estado_actual, count(*) FROM logistica.log_guia_despacho WHERE id LIKE 'GD-HIST-%' GROUP BY 1;
```

## Resultado obtenido

**Carga histórica:** 120 OT, 160 líneas de OT, 120 guías, 120 bultos, 160 líneas de bulto, 510 eventos y 0 incidencias. Las 120 guías quedaron en "Entregado conforme".

**Totales después de la carga:**

| Tabla | Antes (reales) | Carga histórica | Total |
|---|---|---|---|
| `log_guia_despacho` | 15 | 120 | **135** ✅ (requisito: ≥ 100) |
| `log_ot_picking` | 13 | 120 | **133** |
| `log_evento_tracking` | 42 | 510 | **552** |

**Lo que no cambió:**

- Las 15 guías reales siguen intactas.
- Las 10 incidencias existentes siguen siendo 10, ninguna de la carga histórica.
- La pantalla de emisión de guías sigue mostrando solo las 4 OT sin guía (OT-4097, OT-4099, OT-4100 y OT-4101). Las 120 OT históricas no aparecen porque ya tienen guía.

**KPIs de las 120 guías históricas por transportista:**

| Transportista | Guías | Entregas a tiempo | Entrega al primer intento | Horas de despacho a entrega | Costo promedio |
|---|---|---|---|---|---|
| Chilexpress | 74 | 82,4 % | 86,5 % | 24,4 | $13.569 |
| Starken | 29 | 79,3 % | 86,2 % | 50,6 | $13.921 |
| Blue Express | 17 | 88,2 % | 94,1 % | 22,6 | $13.124 |
| **Total** | **120** | **82,5 %** | **87,5 %** | **30,5** | **$13.591** |

Starken tarda más porque su servicio tiene un plazo de 2 días, mientras que los de Chilexpress y Blue Express son de 1 día.
