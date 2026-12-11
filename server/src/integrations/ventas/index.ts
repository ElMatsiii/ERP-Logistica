import { ClienteVentasHttp } from './cliente-http.js';
import { ClienteVentasSimulado } from './cliente-simulado.js';
import { VentasError } from './errores.js';
import type {
  ClienteVentas,
  EstadoConexionVentas,
  ListadoPedidosVentasRespuesta,
  PedidoPagadoVentas,
} from './tipos.js';

export * from './tipos.js';
export { VentasError } from './errores.js';
export type { TipoErrorVentas } from './errores.js';
export { ClienteVentasHttp } from './cliente-http.js';
export { ClienteVentasSimulado } from './cliente-simulado.js';

const TIMEOUT_POR_DEFECTO_MS = 8000;
const MENSAJE_NO_CONFIGURADO =
  'VENTAS_API_URL no está configurada. El módulo requiere conexión real con Ventas (sin datos mock).';

/**
 * Cliente explícito cuando falta VENTAS_API_URL: nunca devuelve pedidos simulados ni mock.
 */
export class ClienteVentasNoConfigurado implements ClienteVentas {
  readonly modo = 'real' as const;

  async verificarConexion(): Promise<EstadoConexionVentas> {
    return { modo: this.modo, ok: false, url: null, latencia_ms: 0, error: MENSAJE_NO_CONFIGURADO };
  }

  async listarPedidosPagados(): Promise<ListadoPedidosVentasRespuesta> {
    throw new VentasError({
      tipo: 'NO_CONFIGURADO',
      mensaje: MENSAJE_NO_CONFIGURADO,
      ruta: '/pedidos',
    });
  }

  async obtenerPedido(idPedido: number): Promise<PedidoPagadoVentas> {
    throw new VentasError({
      tipo: 'NO_CONFIGURADO',
      mensaje: MENSAJE_NO_CONFIGURADO,
      ruta: `/pedidos/${idPedido}`,
    });
  }
}

/**
 * Elige el cliente de Ventas según el entorno (sin fallback silencioso a datos mock):
 * - VENTAS_API_URL con valor -> API HTTP real con Authorization: Bearer VENTAS_API_KEY.
 * - VENTAS_MODO=simulado (explícito, solo pruebas) -> cliente simulado en memoria.
 * - VENTAS_API_URL vacía -> ClienteVentasNoConfigurado (responde error 503, nunca mock).
 */
export function crearClienteVentas(env: NodeJS.ProcessEnv = process.env): ClienteVentas {
  const url = env.VENTAS_API_URL?.trim();
  if (!url) {
    if (env.VENTAS_MODO?.trim().toLowerCase() === 'simulado') {
      return new ClienteVentasSimulado();
    }
    console.warn(`[Ventas] ${MENSAJE_NO_CONFIGURADO}`);
    return new ClienteVentasNoConfigurado();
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
