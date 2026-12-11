# Integración CRM ↔ Logística

**Fecha:** 10/12/2026 · **Repos:** `ElMatsiii/ERP-Logistica` y `Glaz-08/CRM-SisT2`

## Qué integra el CRM con Logística

El CRM muestra a sus ejecutivos el tracking de las guías de cada cliente. Su backend llama a `GET {LOGISTICA_API_URL}/tracking` (adaptador `http-logistica.adapter.ts`) y filtra las guías por el RUT o el nombre del cliente de `master.cliente`. Es la única integración que el CRM tiene con Logística; su plan indica que no necesita nada más de nuestro lado.

## El problema que resuelve este cambio

`GET /api/logistica/tracking` exige el login de personas (JWT de RRHH o, en modo simulado, cabeceras `x-user-*`). El CRM llama sin credencial, así que recibía `401` y mostraba el tracking como no disponible.

## La ruta para el CRM

```http
GET /api/modulos/crm/tracking?busqueda=GD-52341
X-Caller-Module: crm
X-Module-API-Key: <CLAVE_PRIVADA_DEL_CRM>
```

Devuelve lo mismo que `GET /api/logistica/tracking`, con los mismos filtros (`busqueda`, `estado`, `transportista`, `fecha`). Se autentica con la convención que documentó RRHH para las llamadas entre módulos (`Lesgo-RRHH/docs/APIS_MODULOS.md`).

| Situación | Respuesta |
|---|---|
| Clave del CRM correcta | `200` con las guías |
| Falta `MODULE_API_KEYS` o no tiene clave para el módulo | `503` |
| Sin cabeceras, módulo desconocido o clave incorrecta | `401` |
| Otro módulo con su propia clave válida | `403` |

Las cabeceras de módulo no abren ninguna ruta de `/api/logistica`.

## Configuración

Una sola clave, compartida por privado entre los dos equipos (nunca en Git ni en un canal abierto). Se genera con `openssl rand -hex 32`.

| Dónde | Variable | Valor |
|---|---|---|
| `.env` de ERP-Logistica | `MODULE_API_KEYS` | `{"crm":"<clave>"}` |
| `.env` del CRM (`backend/.env`) | `LOGISTICA_API_KEY` | `<clave>` |
| Compose central del ERP, servicio `crm-api` | `LOGISTICA_API_URL` | `http://logistica-server:3001/api/modulos/crm` |

Sin compose central (cada módulo en su PC), la URL del CRM es `http://localhost:3004/api/modulos/crm` si Logística se publica en `:3004`, o `:3001` si no.

## Cambio del lado del CRM

El adaptador envía `X-Caller-Module: crm` y `X-Module-API-Key` con `LOGISTICA_API_KEY`. Es un cambio de unas 15 líneas en `http-logistica.adapter.ts`, más `.env.example` y `docker-compose.yml`, con su test.

## Fuera de alcance

El documento de requerimientos menciona que el CRM entregue a Logística instrucciones de entrega y clientes VIP. El CRM no lo tiene planificado ni hay un campo para eso en su esquema, así que no forma parte de esta integración.
