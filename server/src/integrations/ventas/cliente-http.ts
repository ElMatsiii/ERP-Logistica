import { VentasError, errorDesdeRespuestaVentas } from './errores.js';
import type {
  ClienteVentas,
  DetallePedidoVentasRespuesta,
  EstadoConexionVentas,
  FiltrosPedidosVentas,
  ListadoPedidosVentasRespuesta,
  PedidoPagadoVentas,
} from './tipos.js';

export interface OpcionesClienteVentasHttp {
  /**
   * URL base de Ventas (ej. http://localhost:5000 o http://localhost:5000/api/integracion/logistica).
   * Se normaliza automáticamente para evitar duplicar el prefijo.
   */
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  /** Inyectable para tests */
  fetchFn?: typeof fetch;
}

const PREFIJO_INTEGRACION = '/api/integracion/logistica';

/**
 * Cliente HTTP de solo lectura contra la API de pedidos pagados de Ventas (E-Commerce).
 * Envía Authorization: Bearer <VENTAS_API_KEY> según handoff-pedidos-pagados-logistica.md.
 */
export class ClienteVentasHttp implements ClienteVentas {
  readonly modo = 'real' as const;
  private readonly hostBase: string;
  private readonly apiBase: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;

  constructor(opciones: OpcionesClienteVentasHttp) {
    const limpia = opciones.baseUrl.trim().replace(/\/+$/, '');
    if (limpia.endsWith(PREFIJO_INTEGRACION)) {
      this.apiBase = limpia;
      this.hostBase = limpia.slice(0, -PREFIJO_INTEGRACION.length);
    } else {
      this.hostBase = limpia;
      this.apiBase = `${limpia}${PREFIJO_INTEGRACION}`;
    }
    this.apiKey = opciones.apiKey.trim();
    this.timeoutMs = opciones.timeoutMs ?? 8000;
    this.fetchFn = opciones.fetchFn ?? fetch;
  }

  async verificarConexion(): Promise<EstadoConexionVentas> {
    const inicio = Date.now();
    const url = this.origen();
    try {
      const health = await this.solicitarUrl<{ logisticaOrders?: string }>(
        `${this.hostBase}/api/health`,
        '/api/health',
        false
      );
      return {
        modo: this.modo,
        ok: true,
        url,
        latencia_ms: Date.now() - inicio,
        logisticaOrders: health?.logisticaOrders,
      };
    } catch (err) {
      const mensaje = err instanceof Error ? err.message : String(err);
      return {
        modo: this.modo,
        ok: false,
        url,
        latencia_ms: Date.now() - inicio,
        error: mensaje,
      };
    }
  }

  async listarPedidosPagados(
    filtros: FiltrosPedidosVentas = {}
  ): Promise<ListadoPedidosVentasRespuesta> {
    const params = new URLSearchParams();
    params.set('estado', filtros.estado ?? 'pagada');
    if (filtros.desde) params.set('desde', filtros.desde);
    if (filtros.hasta) params.set('hasta', filtros.hasta);
    if (filtros.limit !== undefined) params.set('limit', String(filtros.limit));
    if (filtros.offset !== undefined) params.set('offset', String(filtros.offset));
    if (filtros.productos !== undefined) params.set('productos', String(filtros.productos));

    const ruta = `/pedidos?${params.toString()}`;
    const data = await this.solicitarUrl<ListadoPedidosVentasRespuesta>(
      `${this.apiBase}${ruta}`,
      `${PREFIJO_INTEGRACION}${ruta}`,
      true
    );

    if (!data || !Array.isArray(data.pedidos)) {
      throw new VentasError({
        tipo: 'RESPUESTA_INVALIDA',
        mensaje: 'Ventas devolvió un listado de pedidos con formato inesperado',
        ruta: `${PREFIJO_INTEGRACION}${ruta}`,
      });
    }

    return {
      success: Boolean(data.success ?? true),
      total: Number(data.total ?? data.pedidos.length),
      limit: Number(data.limit ?? filtros.limit ?? 50),
      offset: Number(data.offset ?? filtros.offset ?? 0),
      pedidos: data.pedidos,
    };
  }

  async obtenerPedido(idPedido: number): Promise<PedidoPagadoVentas> {
    const ruta = `/pedidos/${encodeURIComponent(idPedido)}`;
    const data = await this.solicitarUrl<DetallePedidoVentasRespuesta>(
      `${this.apiBase}${ruta}`,
      `${PREFIJO_INTEGRACION}${ruta}`,
      true
    );

    if (!data || !data.pedido || typeof data.pedido.id_pedido !== 'number') {
      throw new VentasError({
        tipo: 'RESPUESTA_INVALIDA',
        mensaje: `Ventas devolvió un detalle inválido para el pedido ${idPedido}`,
        ruta: `${PREFIJO_INTEGRACION}${ruta}`,
      });
    }

    return data.pedido;
  }

  private async solicitarUrl<T>(
    urlCompleta: string,
    rutaLog: string,
    conAuth: boolean
  ): Promise<T> {
    const controlador = new AbortController();
    const temporizador = setTimeout(() => controlador.abort(), this.timeoutMs);

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (conAuth && this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let respuesta: Response;
    try {
      respuesta = await this.fetchFn(urlCompleta, {
        method: 'GET',
        headers,
        signal: controlador.signal,
      });
    } catch (err: any) {
      if (controlador.signal.aborted) {
        throw new VentasError({
          tipo: 'TIMEOUT',
          mensaje: `Ventas no respondió en ${this.timeoutMs} ms (GET ${rutaLog})`,
          ruta: rutaLog,
        });
      }
      const causa = err?.cause?.code || err?.code || err?.message || 'error de red';
      throw new VentasError({
        tipo: 'SIN_CONEXION',
        mensaje: `No se pudo conectar con Ventas en ${this.origen()} (${causa})`,
        ruta: rutaLog,
      });
    } finally {
      clearTimeout(temporizador);
    }

    const texto = await respuesta.text();
    let json: unknown = null;
    if (texto) {
      try {
        json = JSON.parse(texto);
      } catch {
        if (respuesta.ok) {
          throw new VentasError({
            tipo: 'RESPUESTA_INVALIDA',
            mensaje: `Ventas respondió contenido que no es JSON (GET ${rutaLog})`,
            ruta: rutaLog,
            status: respuesta.status,
          });
        }
      }
    }

    if (!respuesta.ok) {
      throw errorDesdeRespuestaVentas(respuesta.status, rutaLog, json);
    }

    return json as T;
  }

  private origen(): string {
    try {
      return new URL(this.hostBase).origin;
    } catch {
      return this.hostBase;
    }
  }
}
