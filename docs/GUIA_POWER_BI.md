# Guía de Analítica, KPIs y Power BI — Módulo de Logística y Transporte
**LesGo ERP — Sistemas de Información II (UCN)**  
*Grupo 6: Logística y Transporte · Sprint 4*

---

## 0. Inicio Rápido: Abrir el Proyecto Listo en Power BI Desktop

El repositorio ya incluye el proyecto Power BI completo en formato **PBIP (TMDL + PBIR)** listo para abrir en Power BI Desktop:

- **Archivo a abrir:** `powerbi/LesGo_Logistica_KPIs.pbip`
- **Qué trae preconfigurado:**
  - Conexión Power Query (M) a Neon PostgreSQL (`si2_22026`, esquema `logistica`, sin contraseñas guardadas) para las 4 vistas (`v_kpi_despachos`, `v_kpi_picking`, `v_kpi_recepciones`, `v_kpi_recepciones_detalle`).
  - Tabla calendario `Dim_Calendario` marcada como Tabla de fechas y las 4 relaciones activas `1 -> *`.
  - Tabla `_Medidas` con las **22 medidas DAX** (las 17 del catálogo + 5 medidas auxiliares de cubicación y muelle) organizadas en carpetas.
  - **3 páginas ya diseñadas** (32 visuales con paleta corporativa LesGo):
    1. *Resumen Ejecutivo y SLA*
    2. *Couriers, Costos y Cubicación*
    3. *Picking y Calidad en Muelle*

### Pasos para refrescar y publicar:
1. Haz doble clic en `powerbi/LesGo_Logistica_KPIs.pbip` (se abre en **Power BI Desktop**).
2. Haz clic en **Actualizar** (en la barra superior). Cuando Power BI pida credenciales de PostgreSQL, selecciona **Base de datos**, ingresa el usuario y contraseña de Neon (con cifrado SSL habilitado) y confirma.
3. Revisa las 3 páginas con los datos vivos de Neon. Si lo necesitas en un solo archivo, guarda una copia con **Archivo -> Guardar como -> Archivo de Power BI (.pbix)**.
4. Haz clic en **Publicar** (requiere iniciar sesión con tu cuenta institucional/Microsoft de Power BI) para subirlo a Power BI Service y luego pegar la URL en el ERP (sección 6).

> Las secciones 1 a 5 documentan la arquitectura y fórmulas de referencia en caso de que necesites auditar o recrear alguna parte manualmente.

---

## 1. Preparación de la Base de Datos en Neon

Antes de abrir Power BI Desktop, asegúrate de tener aplicadas las vistas analíticas en el esquema `logistica`:

```bash
npm run db:ddl
```

Esto ejecuta de forma idempotente `db/ddl/006_vistas_kpis_powerbi.sql`, creando **5 vistas de solo lectura** dentro del esquema `logistica` (sin tocar tablas de otros módulos):

| Vista SQL | Grano (1 fila por...) | Uso en Power BI |
|---|---|---|
| `logistica.v_kpi_despachos` | Guía de despacho (`log_guia_despacho`) | Tabla de hechos principal: OTD, FADR, lead times, fletes, cubicación, transportista, comuna/región e incidencias |
| `logistica.v_kpi_picking` | Orden de trabajo (`log_ot_picking`) | Eficiencia de recolección, Fill Rate y proporción de OTs cerradas vs parciales |
| `logistica.v_kpi_recepciones` | Acta de recepción (`log_recepcion`) | Calidad de entregas de proveedores en muelle (conformidad y tasa de daño) |
| `logistica.v_kpi_recepciones_detalle` | Línea de acta (`log_recepcion_detalle`) | Pareto de motivos de daño y análisis por producto/bodega |
| `logistica.v_kpi_resumen_mensual` | Mes + Transportista + Flag histórica | Validación rápida de totales y tabla ejecutiva mensual |

> **Carga histórica (120+ guías):** si tu equipo ya aprobó aplicar la carga histórica del Sprint 4 (`db/datos/007_carga_historica_guias.sql`, junio a octubre 2026), todas las vistas exponen la columna booleana `es_carga_historica` (`GD-HIST-*` / `OT-HIST-*`) para incluir o filtrar esos registros con un segmentador en Power BI.

---

## 2. Conexión desde Power BI Desktop a Neon PostgreSQL

1. Abre **Power BI Desktop**.
2. Haz clic en **Obtener datos -> Más... -> Base de datos -> Base de datos PostgreSQL -> Conectar**.
3. Completa los parámetros de tu `.env` (extraídos de `DATABASE_URL`):
   - **Servidor:** `<HOST_NEON>` (ej. `ep-xxxx-pooler.sa-east-1.aws.neon.tech`)
   - **Base de datos:** `si2_22026`
   - **Modo de conectividad:** `Importar` *(recomendado para mayor velocidad en Power BI Desktop y publicación en Power BI Service)*
4. En **Credenciales**, selecciona **Base de datos**, ingresa el usuario y contraseña de Neon y mantén **cifrado SSL habilitado**.
5. En el **Navegador**, despliega el esquema `logistica` y marca las 4 vistas principales:
   - `logistica.v_kpi_despachos`
   - `logistica.v_kpi_picking`
   - `logistica.v_kpi_recepciones`
   - `logistica.v_kpi_recepciones_detalle`
6. Haz clic en **Transformar datos** (Power Query) solo para verificar que los tipos sean correctos (`costo_envio`, `peso_*` como número decimal; `fecha_*_dia` como Fecha; `entregado_*` y `es_carga_historica` como Verdadero/Falso) y luego **Cerrar y aplicar**.

---

## 3. Modelo de Datos en Power BI (Tabla Calendario + Relaciones)

Crea una tabla de calendario unificada en **Modelado -> Nueva tabla**:

```dax
Dim_Calendario =
VAR FechaMin =
    MIN(
        MIN(v_kpi_despachos[fecha_emision_dia]),
        DATE(2026, 6, 1)
    )
VAR FechaMax =
    MAX(
        MAX(v_kpi_despachos[fecha_emision_dia]),
        TODAY()
    )
RETURN
ADDCOLUMNS(
    CALENDAR(FechaMin, FechaMax),
    "Anio", YEAR([Date]),
    "MesNum", MONTH([Date]),
    "MesNombre", FORMAT([Date], "mmm yyyy"),
    "Periodo", FORMAT([Date], "YYYY-MM"),
    "Trimestre", "T" & FORMAT([Date], "Q") & "-" & YEAR([Date])
)
```

En la vista de **Modelo**:
1. Marca `Dim_Calendario` como **Tabla de fechas** (columna `Date`).
2. Ordena `Dim_Calendario[MesNombre]` por `Dim_Calendario[Periodo]`.
3. Crea las relaciones de uno a muchos (`1 -> *`, filtro único):
   - `Dim_Calendario[Date]` -> `v_kpi_despachos[fecha_emision_dia]` *(activa)*
   - `Dim_Calendario[Date]` -> `v_kpi_picking[fecha_creacion_dia]` *(activa)*
   - `Dim_Calendario[Date]` -> `v_kpi_recepciones[fecha_recepcion_dia]` *(activa)*
   - `v_kpi_recepciones[recepcion_id]` -> `v_kpi_recepciones_detalle[recepcion_id]` *(activa)*

---

## 4. Catálogo de Medidas DAX (Listas para Copiar)

Crea una tabla vacía llamada `_Medidas` (Inicio -> Especificar datos) y agrega estas medidas:

### A. Nivel de Servicio y Cumplimiento (SLA)

```dax
Total Guias =
COUNTROWS(v_kpi_despachos)
```

```dax
Guias Entregadas =
CALCULATE(
    COUNTROWS(v_kpi_despachos),
    v_kpi_despachos[entregado] = TRUE()
)
```

```dax
Entregas A Tiempo =
CALCULATE(
    COUNTROWS(v_kpi_despachos),
    v_kpi_despachos[entregado_a_tiempo] = TRUE()
)
```

```dax
Evaluables OTD =
CALCULATE(
    COUNTROWS(v_kpi_despachos),
    NOT ISBLANK(v_kpi_despachos[entregado_a_tiempo])
)
```

```dax
OTD % =
DIVIDE([Entregas A Tiempo], [Evaluables OTD], BLANK())
```

```dax
FADR % (Primer Intento) =
VAR PrimerIntento =
    CALCULATE(
        COUNTROWS(v_kpi_despachos),
        v_kpi_despachos[entregado_primer_intento] = TRUE()
    )
RETURN
DIVIDE(PrimerIntento, [Guias Entregadas], BLANK())
```

```dax
Tasa Entregas Fallidas % =
VAR ConFalla =
    CALCULATE(
        COUNTROWS(v_kpi_despachos),
        v_kpi_despachos[tuvo_entrega_fallida] = TRUE()
    )
RETURN
DIVIDE(ConFalla, [Total Guias], 0)
```

```dax
Meta OTD = 0.90
```

### B. Tiempos Logísticos (Lead Times)

```dax
Lead Time Transito (Dias) =
AVERAGE(v_kpi_despachos[dias_transito_real])
```

```dax
Lead Time Preparacion (Horas) =
AVERAGE(v_kpi_despachos[horas_preparacion])
```

### C. Costos de Flete y Eficiencia Volumétrica

```dax
Costo Total Fletes =
SUM(v_kpi_despachos[costo_envio])
```

```dax
Costo Promedio Flete =
AVERAGE(v_kpi_despachos[costo_envio])
```

```dax
Costo por Kg Cobrado =
DIVIDE(
    SUM(v_kpi_despachos[costo_envio]),
    SUM(v_kpi_despachos[peso_cobrado_kg]),
    0
)
```

```dax
% Cobrado por Volumen =
VAR PorVolumen =
    CALCULATE(
        COUNTROWS(v_kpi_despachos),
        v_kpi_despachos[cobrado_por_volumen] = TRUE()
    )
RETURN
DIVIDE(PorVolumen, [Total Guias], 0)
```

### D. Picking y Recepción en Muelle (Inbound)

```dax
Fill Rate Picking % =
DIVIDE(
    SUM(v_kpi_picking[unidades_recolectadas]),
    SUM(v_kpi_picking[unidades_solicitadas]),
    BLANK()
)
```

```dax
Conformidad Recepciones % =
VAR Conformes =
    CALCULATE(
        COUNTROWS(v_kpi_recepciones),
        v_kpi_recepciones[es_conforme] = TRUE()
    )
RETURN
DIVIDE(Conformes, COUNTROWS(v_kpi_recepciones), BLANK())
```

```dax
Tasa Dano Muelle % =
DIVIDE(
    SUM(v_kpi_recepciones[unidades_danadas]),
    SUM(v_kpi_recepciones[unidades_recibidas]),
    BLANK()
)
```

*(Formatea las medidas `%` como Porcentaje con 1 decimal, y los costos como Moneda `$ CLP` sin decimales).*

---

## 5. Diseño Recomendado del Tablero (3 Páginas)

### Página 1: Resumen Ejecutivo y Cumplimiento SLA
* **Segmentadores superiores:** `Dim_Calendario[Periodo]`, `v_kpi_despachos[transportista]`, `v_kpi_despachos[region]`, `v_kpi_despachos[es_carga_historica]`.
* **Tarjetas KPI:** `Total Guias`, `OTD %` (con formato condicional verde >= 90%), `FADR % (Primer Intento)`, `Lead Time Transito (Dias)`, `Costo Total Fletes`.
* **Gráfico combinado (columnas + línea):** Eje X `Dim_Calendario[MesNombre]`, Columnas `Total Guias`, Línea `OTD %` + línea constante en `Meta OTD` (90%).
* **Gráfico de anillo / barras:** `Total Guias` por `v_kpi_despachos[estado_actual]`.
* **Mapa coroplético / barras horizontales:** `Total Guias` y `OTD %` por `v_kpi_despachos[comuna]`.

### Página 2: Couriers, Costos y Cubicación Volumétrica
* **Matriz comparativa por `transportista` y `servicio`:** `Total Guias`, `OTD %`, `Tasa Entregas Fallidas %`, `Lead Time Transito (Dias)`, `% Cobrado por Volumen`, `Costo Promedio Flete`, `Costo Total Fletes`.
* **Gráfico de dispersión (Scatter):** Eje X `Costo Promedio Flete`, Eje Y `OTD %`, Tamaño `Total Guias`, Leyenda `transportista` (permite identificar el courier con mejor relación precio/servicio).
* **Barras agrupadas:** `SUM(peso_real_total_kg)` vs `SUM(peso_volumetrico_total_kg)` por `transportista` para auditar el impacto del factor volumétrico (4000 vs 5000).

### Página 3: Bodega — Picking y Calidad de Recepción en Muelle
* **Tarjetas KPI:** `Fill Rate Picking %`, `Conformidad Recepciones %`, `Tasa Dano Muelle %`, `SUM(v_kpi_recepciones[unidades_aptas])`.
* **Barras apiladas:** OTs por `v_kpi_picking[estado_ot]` y `v_kpi_picking[nombre_operador]`.
* **Pareto de motivos de daño:** Eje X `v_kpi_recepciones_detalle[motivo_dano]` (filtrando `cantidad_danada > 0`), Valores `SUM(cantidad_danada)`.
* **Tabla de incidencias:** guías con `cantidad_incidencias > 0`, `derivada_postventa` e `incidencia_resuelta`.

---

## 6. Publicación e Integración dentro de LesGo ERP

Una vez publicado tu informe en Power BI Service:
1. En Power BI Service ve a **Archivo -> Insertar informe -> Publicar en la web (público)** o **Sitio web o portal** y copia la URL `https://app.powerbi.com/...`.
2. Para mostrarlo dentro de la pestaña **Analítica y KPIs -> Power BI** de LesGo ERP (solo visible para `COORDINADOR_LOGISTICA`):
   - **Opción fija (recomendada para demo/entrega):** coloca la URL en `client/.env`:
     ```env
     VITE_POWERBI_EMBED_URL="https://app.powerbi.com/view?r=..."
     ```
   - **Opción rápida en vivo:** pégala directamente en el formulario de la subvista **Power BI** dentro del ERP (queda guardada en el navegador).
