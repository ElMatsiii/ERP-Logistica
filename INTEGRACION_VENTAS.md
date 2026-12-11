# Contrato de Integración (Consultas API REST): Logística y Transporte -> Ventas / E-commerce
**LesGo ERP — Sistemas de Información II (UCN)**  
*Módulo Proveedor de Consultas: Logística y Transporte (Puerto 3001)*  
*Módulo Consumidor: E-commerce y Ventas*

---

## 1. Arquitectura y Reglas de Aislamiento

Toda comunicación entre módulos del ERP LesGo se realiza **exclusivamente mediante HTTP REST API**:

* **Sin consultas SQL cruzadas:** Logística opera únicamente sobre tablas propias de su esquema (`logistica.*`). No lee ni modifica tablas del esquema `ecommerce_ventas` ni de ningún otro módulo.
* **Endpoints de solo lectura para Ventas:** En esta etapa, Logística expone exclusivamente endpoints de consulta para que Ventas pueda cotizar envíos, validar cobertura comunal y consultar el estado de tracking en tiempo real.
* **Consumo futuro desde Ventas hacia Logística:** Para obtener pedidos pagados de Ventas, Logística consumirá los endpoints HTTP REST que exponga el módulo de Ventas una vez definidos por su equipo.
* **Dimensiones de productos:** Cuando Ventas cotiza enviando únicamente `{ id_producto, cantidad }`, Logística consulta el peso y medidas del set a través de la API REST de Inventario (`GET /api/v1/productos/:id`), nunca por SQL directo.

---

## 2. URL Base y Configuración

```env
# En el .env del módulo de Ventas:
LOGISTICA_API_URL=http://localhost:3001
```

*Las rutas están disponibles tanto bajo `/api/logistica/ventas/*` como bajo el alias `/api/ventas-integration/*`.*

---

## 3. Especificación de Endpoints Expuestos (Solo Lectura)

### Endpoint 1: Listar Comunas Registradas
*Retorna el catálogo de comunas registradas en Logística junto a su región, para poblar selectores de dirección en el checkout.*

* **Método:** `GET`
* **Ruta:** `/api/logistica/ventas/comunas`
* **Respuesta Exitosa (`200 OK`):**
```json
{
  "total": 12,
  "comunas": [
    {
      "id": 101,
      "nombre": "La Serena",
      "region_id": 5,
      "region": "Coquimbo (IV Región)"
    },
    {
      "id": 102,
      "nombre": "Coquimbo",
      "region_id": 5,
      "region": "Coquimbo (IV Región)"
    }
  ]
}
```

---

### Endpoint 2: Consultar Cobertura por Comuna
*Verifica si Logística cuenta con cobertura vigente en una comuna y qué couriers/servicios la atienden (acepta búsqueda insensible a mayúsculas y tildes).*

* **Método:** `GET`
* **Ruta:** `/api/logistica/ventas/cobertura?comuna=La%20Serena`
* **Respuesta Exitosa (`200 OK`):**
```json
{
  "comuna_consultada": "La Serena",
  "comuna_encontrada": true,
  "comuna_id": 101,
  "comuna_nombre": "La Serena",
  "region": "Coquimbo (IV Región)",
  "cobertura_disponible": true,
  "servicios_disponibles": [
    {
      "transportista_id": 1,
      "transportista": "Chilexpress",
      "servicio_id": 1,
      "tipo_envio": "Chilexpress Prioritario (24h)",
      "dias_entrega_estimados": 1
    },
    {
      "transportista_id": 2,
      "transportista": "Starken",
      "servicio_id": 4,
      "tipo_envio": "Starken Normal a Domicilio",
      "dias_entrega_estimados": 2
    }
  ]
}
```

---

### Endpoint 3: Cotizar Envío y Opciones de Couriers (Checkout)
*Operación de cálculo sin efectos secundarios en BD. Permite a Ventas calcular opciones de couriers con cobertura vigente, plazos estimados y precio final de despacho antes de que el cliente pague.*

* **Método:** `POST`
* **Ruta:** `/api/logistica/ventas/cotizar-envio`
* **Headers:** `Content-Type: application/json`
* **Body Request:**
```json
{
  "comuna_destino": "La Serena",
  "peso_kg": 2.5,
  "productos": [
    {
      "id_producto": 112,
      "cantidad": 1
    }
  ]
}
```
*(Si `productos` incluye `peso_unitario_kg`, `largo_cm`, `alto_cm` y `ancho_cm`, se usan directamente; si se omiten, Logística los consulta a la API REST de Inventario.)*

* **Respuesta Exitosa (`200 OK`):**
```json
{
  "comuna_destino": "La Serena",
  "cobertura_disponible": true,
  "total_bultos": 1,
  "peso_cobrado_kg": 11.9,
  "opciones_envio": [
    {
      "transportista_id": 2,
      "transportista": "Starken",
      "servicio_id": 4,
      "tipo_envio": "Starken Normal a Domicilio",
      "dias_entrega_estimados": 2,
      "peso_facturable_kg": 14.88,
      "precio_envio": 18800,
      "cobertura": true
    },
    {
      "transportista_id": 1,
      "transportista": "Chilexpress",
      "servicio_id": 1,
      "tipo_envio": "Chilexpress Prioritario (24h)",
      "dias_entrega_estimados": 1,
      "peso_facturable_kg": 11.9,
      "precio_envio": 15300,
      "cobertura": true
    }
  ]
}
```
*Si la comuna no tiene cobertura o no existe en el catálogo, responde `200 OK` con `cobertura_disponible: false` y `opciones_envio: []`.*

---

### Endpoint 4: Consultar Tracking de Envío en Tiempo Real
*Permite a Ventas consultar el estado actual, courier, código de seguimiento, tarifa aplicada e historial de hitos del paquete para mostrarlo al cliente en su portal.*

* **Método:** `GET`
* **Ruta:** `/api/logistica/ventas/tracking/:criterio`  
  *(donde `:criterio` puede ser el `id_pedido` numérico ej. `10294`, `PED-10294`, el código de seguimiento ej. `CHX-774091-CL`, el ID de guía `GD-52301` o el ID de OT `OT-4091`)*
* **Respuesta Exitosa (`200 OK`):**
```json
{
  "encontrado": true,
  "id_pedido": 10294,
  "courier": "Chilexpress",
  "numero_seguimiento": "CHX-774091-CL",
  "estado_envio": "entregado",
  "fecha_despacho": "2026-11-16T20:48:31.631Z",
  "fecha_entrega_estimada": "2026-11-17",
  "fecha_entrega": "2026-11-18T15:10:00.000Z",
  "eventos": [
    {
      "fecha": "2026-11-16T20:48:31.890Z",
      "descripcion": "Bulto embalado con sello de seguridad LEGO",
      "ubicacion": "La Serena"
    }
  ],
  "codigo_seguimiento": "CHX-774091-CL",
  "num_seguimiento": "CHX-774091-CL",
  "guia_despacho_id": "GD-52301",
  "transportista": "Chilexpress",
  "tipo_envio": "Chilexpress Prioritario (24h)",
  "precio_envio": 22400,
  "estado_actual": "Entregado conforme",
  "direccion_destino": "Av. Cuatro Esquinas 1420, La Serena",
  "historial_eventos": [
    {
      "fecha": "2026-11-16T20:48:31.890Z",
      "estado": "Preparado",
      "observacion": "Bulto embalado con sello de seguridad LEGO",
      "responsable": "M. Pizarro"
    }
  ]
}
```
*Si no existe una guía emitida para el criterio consultado, responde `404 Not Found` con `{ "encontrado": false, "estado_actual": "SIN_DESPACHO", ... }`.*

---

## 4. Guía de Conexión Rápida para el Backend de Ventas

En el backend de Ventas (`backend/controllers/pedidosController.js`), para consultar el seguimiento real de Logística manteniendo compatibilidad con su componente `OrderDetailModal.tsx`:

```javascript
const LOGISTICA_API_URL = process.env.LOGISTICA_API_URL || 'http://localhost:3001';

let envio = null;
try {
  const resp = await fetch(`${LOGISTICA_API_URL}/api/logistica/ventas/tracking/${pedido.id_pedido}`, {
    signal: AbortSignal.timeout(2000),
  });
  if (resp.ok) {
    const data = await resp.json();
    if (data.encontrado) {
      envio = data; // Contiene courier, numero_seguimiento, estado_envio, fecha_entrega_estimada, eventos
    }
  }
} catch (e) {
  // Fallback si Logística no está disponible temporalmente
  envio = getEnvioPorPedido(pedido.id_pedido);
}
```

---

## 5. Consumo de Pedidos Pagados desde Ventas hacia Logística (Pull)

Siguiendo el handoff entregado por Ventas (`handoff-pedidos-pagados-logistica.md`), Logística consume por HTTP REST de solo lectura los pedidos pagados de Ventas mediante `server/src/integrations/ventas/` y genera OTs locales de forma idempotente en `logistica.log_ot_picking`.

### Variables de entorno en Logística (`.env`)

| Variable | Valor |
|---|---|
| `VENTAS_API_URL` | URL base del backend de Ventas (`http://localhost:5000` o `http://localhost:8080`). Obligatoria en runtime: si queda vacía **no hay fallback a mock** y responde `503`. |
| `VENTAS_API_KEY` | Clave de servicio (`LOGISTICA_INTEGRATION_API_KEY` de Ventas), enviada como `Authorization: Bearer <clave>`. |
| `VENTAS_TIMEOUT_MS` | Tiempo máximo de espera por llamada en ms (por defecto `8000`). |
| `VENTAS_SYNC_INTERVALO_MS` | Intervalo en ms para el timer de sincronización automática en el servidor. Por defecto `0` (desactivado para no escribir OTs en Neon al correr `npm run dev`); en la demo configurar p. ej. `30000`. |
| `VENTAS_SOLO_OTS_REALES` | `false` por defecto (lista todas las OTs pendientes en `log_ot_picking`). `true` filtra Emisión únicamente a OTs con prefijo `OT-V-` importadas desde Ventas. |
| `VENTAS_MODO` | Opcional. Solo `simulado` (con `VENTAS_API_URL` vacía) habilita el cliente en memoria para pruebas automatizadas. |

### Endpoints internos en Logística (requieren sesión RRHH)
- `GET /api/logistica/integraciones/ventas`: reporta el modo del cliente (`real` o `simulado`) y el estado de `GET /api/health` de Ventas (`503` si no está configurado o no responde).
- `POST /api/logistica/integraciones/ventas/sincronizar` (permiso `EMITIR_GUIA`): ejecuta el pull paginado (`GET /api/integracion/logistica/pedidos?estado=pagada&limit=200&productos=true`), resuelve la comuna contra `log_comuna`, valida un operador disponible en RRHH y crea de forma atómica e idempotente (`id_pedido` / `OT-V-<id_pedido>`) la dirección y OT correspondiente.
- Cuando `VENTAS_SYNC_INTERVALO_MS > 0`, el servidor ejecuta este pull periódicamente en segundo plano y el frontend refresca `GET /api/logistica/pedidos-pendientes` en modo solo lectura (sin disparar pulls a Ventas por cada pestaña).

### Decisiones de contrato acordadas con Ventas
- **D1 (`envio_seleccionado` en `null`):** aceptado; Logística asigna `transportista_id` y `servicio_id` al emitir la Guía de Despacho.
- **D2 (`direccion_entrega` texto libre):** aceptado; Logística guarda `calle` completa y normaliza `numero: null` como `'S/N'` (sin mostrar `#S/N` en UI).
- **D6 (`productos=true` por defecto):** aceptado; evita llamadas adicionales por pedido.
- **T6 (`tipo_carga`):** no requerido por Logística (las medidas y peso vienen desde la API de Inventario).
- **A1 (autenticación):** `Authorization: Bearer <VENTAS_API_KEY>`.
- **A2 / A3 (polling y filtros):** pull bajo demanda y/o incremental por `pagado_en` (`desde`) con los filtros actuales (`estado`, `desde`, `hasta`, `limit`, `offset`, `productos`).
