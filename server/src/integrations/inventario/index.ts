import { ClienteInventarioHttp } from './cliente-http.js';
import { ClienteInventarioSimulado } from './cliente-simulado.js';
import { InventarioError } from './errores.js';
import type { ClienteInventario, EstadoConexionInventario } from './tipos.js';

export * from './tipos.js';
export { InventarioError } from './errores.js';
export type { TipoErrorInventario } from './errores.js';
export { ClienteInventarioHttp } from './cliente-http.js';
export { ClienteInventarioSimulado } from './cliente-simulado.js';

const TIMEOUT_POR_DEFECTO_MS = 8000;
const MENSAJE_NO_CONFIGURADO =
  'INVENTARIO_API_URL no está configurada. El módulo requiere conexión real con Inventario (sin datos mock).';

/**
 * Cliente explícito cuando falta INVENTARIO_API_URL: nunca devuelve datos simulados ni mock.
 */
export class ClienteInventarioNoConfigurado implements ClienteInventario {
  readonly modo = 'real' as const;

  async verificarConexion(): Promise<EstadoConexionInventario> {
    return { modo: this.modo, ok: false, url: null, error: MENSAJE_NO_CONFIGURADO };
  }

  private fallar(ruta: string): never {
    throw new InventarioError({ tipo: 'SIN_CONEXION', mensaje: MENSAJE_NO_CONFIGURADO, ruta });
  }

  async obtenerProducto(idProducto: number) {
    return this.fallar(`/productos/${idProducto}`);
  }

  async obtenerBodegas() {
    return this.fallar('/bodegas');
  }

  async obtenerStock(idProducto: number) {
    return this.fallar(`/stock/${idProducto}`);
  }

  async obtenerReserva(idPedido: number) {
    return this.fallar(`/reservas?id_pedido=${idPedido}`);
  }

  async registrarDespacho() {
    return this.fallar('/movimientos/despacho');
  }

  async registrarRecepcion() {
    return this.fallar('/movimientos/recepcion');
  }
}

/**
 * Elige el cliente según el entorno (sin fallback silencioso a datos mock):
 * - INVENTARIO_API_URL con valor -> API HTTP real con INVENTARIO_API_KEY como Bearer.
 * - INVENTARIO_MODO=simulado (explícito, solo pruebas) -> cliente simulado en memoria.
 * - INVENTARIO_API_URL vacía -> ClienteInventarioNoConfigurado (responde error 503, nunca mock).
 */
export function crearClienteInventario(env: NodeJS.ProcessEnv = process.env): ClienteInventario {
  const url = env.INVENTARIO_API_URL?.trim();
  if (!url) {
    if (env.INVENTARIO_MODO?.trim().toLowerCase() === 'simulado') {
      return new ClienteInventarioSimulado();
    }
    console.warn(`[Inventario] ${MENSAJE_NO_CONFIGURADO}`);
    return new ClienteInventarioNoConfigurado();
  }

  const apiKey = env.INVENTARIO_API_KEY?.trim() ?? '';
  if (!apiKey) {
    console.warn('[Inventario] Falta INVENTARIO_API_KEY: reservas, despacho y recepción responderán 401.');
  }

  const timeoutMs = Number(env.INVENTARIO_TIMEOUT_MS) > 0 ? Number(env.INVENTARIO_TIMEOUT_MS) : TIMEOUT_POR_DEFECTO_MS;
  console.log(`[Inventario] Cliente REAL hacia ${url} (timeout ${timeoutMs} ms).`);
  return new ClienteInventarioHttp({ baseUrl: url, apiKey, timeoutMs });
}

let instancia: ClienteInventario | null = null;

/**
 * Cliente compartido por el servidor. Se crea en el primer uso (no al importar el módulo),
 * para que ya estén cargadas las variables del .env.
 */
export function obtenerClienteInventario(): ClienteInventario {
  if (!instancia) instancia = crearClienteInventario();
  return instancia;
}

/** Solo para tests: permite inyectar un cliente o volver a leer el entorno. */
export function fijarClienteInventario(cliente: ClienteInventario | null): void {
  instancia = cliente;
}
