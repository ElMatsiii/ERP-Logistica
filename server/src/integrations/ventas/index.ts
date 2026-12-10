import { ClienteVentasHttp } from './cliente-http.js';
import { ClienteVentasSimulado } from './cliente-simulado.js';
import type { ClienteVentas } from './tipos.js';

export * from './tipos.js';
export { VentasError } from './errores.js';
export type { TipoErrorVentas } from './errores.js';
export { ClienteVentasHttp } from './cliente-http.js';
export { ClienteVentasSimulado } from './cliente-simulado.js';

const TIMEOUT_POR_DEFECTO_MS = 8000;

/**
 * Elige el cliente de Ventas según el entorno:
 * - VENTAS_API_URL vacía -> cliente simulado (sin red).
 * - VENTAS_API_URL con valor -> API HTTP real con Authorization: Bearer VENTAS_API_KEY.
 */
export function crearClienteVentas(env: NodeJS.ProcessEnv = process.env): ClienteVentas {
  const url = env.VENTAS_API_URL?.trim();
  if (!url) {
    console.warn('[Ventas] VENTAS_API_URL vacía: se usa el cliente SIMULADO (no se llama a Ventas).');
    return new ClienteVentasSimulado();
  }

  const apiKey = env.VENTAS_API_KEY?.trim() ?? '';
  if (!apiKey) {
    console.warn('[Ventas] Falta VENTAS_API_KEY: /api/integracion/logistica/pedidos responderá 401.');
  }

  const timeoutMs =
    Number(env.VENTAS_TIMEOUT_MS) > 0 ? Number(env.VENTAS_TIMEOUT_MS) : TIMEOUT_POR_DEFECTO_MS;
  console.log(`[Ventas] Cliente REAL hacia ${url} (timeout ${timeoutMs} ms).`);
  return new ClienteVentasHttp({ baseUrl: url, apiKey, timeoutMs });
}

let instancia: ClienteVentas | null = null;

/** Cliente compartido por el servidor (se inicializa al primer uso, tras cargar .env). */
export function obtenerClienteVentas(): ClienteVentas {
  if (!instancia) instancia = crearClienteVentas();
  return instancia;
}

/** Solo para tests: permite inyectar un cliente o volver a leer el entorno. */
export function fijarClienteVentas(cliente: ClienteVentas | null): void {
  instancia = cliente;
}
