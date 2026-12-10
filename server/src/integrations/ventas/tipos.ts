/**
 * Contrato de datos de la API de Ventas (E-Commerce) para Logística (pull de solo lectura).
 * Basado en handoff-pedidos-pagados-logistica.md (2026-12-10).
 */

export interface ClientePedidoVentas {
  id_cliente: number;
  nombre: string | null;
  rut: string | null;
  telefono: string | null;
}

export interface DireccionEntregaVentas {
  calle: string | null;
  numero: string | null;
  depto: string | null;
  referencia: string | null;
  comuna: string | null;
  region: string | null;
}

export interface EnvioSeleccionadoVentas {
  transportista_id: number | null;
  servicio_id: number | null;
}

export interface ProductoPedidoVentas {
  id_producto: number;
  sku: string | null;
  nombre: string | null;
  cantidad: number;
  precio_unitario: number;
}

export interface PedidoPagadoVentas {
  id_pedido: number;
  estado: string;
  fecha_pedido: string;
  pagado_en: string | null;
  monto_total: number;
  metodo_pago: string | null;
  observaciones: string;
  cliente: ClientePedidoVentas;
  direccion_entrega: DireccionEntregaVentas;
  envio_seleccionado: EnvioSeleccionadoVentas;
  productos?: ProductoPedidoVentas[];
}

export interface ListadoPedidosVentasRespuesta {
  success: boolean;
  total: number;
  limit: number;
  offset: number;
  pedidos: PedidoPagadoVentas[];
}

export interface DetallePedidoVentasRespuesta {
  success: boolean;
  pedido: PedidoPagadoVentas;
}

export interface FiltrosPedidosVentas {
  /** Solo 'pagada' admitido por Ventas en el listado */
  estado?: 'pagada';
  /** ISO-8601: pagado_en >= desde (polling incremental) */
  desde?: string;
  /** ISO-8601: pagado_en < hasta */
  hasta?: string;
  /** Entre 1 y 200 (default 50 en Ventas) */
  limit?: number;
  /** Paginación por desplazamiento */
  offset?: number;
  /** true por defecto; false omite el bloque productos */
  productos?: boolean;
}

export interface ErrorRespuestaVentas {
  success?: boolean;
  code?: string;
  error?: string;
  message?: string;
}

export interface EstadoConexionVentas {
  modo: 'real' | 'simulado';
  ok: boolean;
  url: string | null;
  latencia_ms: number;
  logisticaOrders?: string;
  error?: string;
}

/**
 * Puerto hacia el módulo de Ventas / E-Commerce (solo lectura).
 * Permite alternar entre API HTTP real y cliente simulado sin acoplar el servicio.
 */
export interface ClienteVentas {
  readonly modo: 'real' | 'simulado';
  verificarConexion(): Promise<EstadoConexionVentas>;
  listarPedidosPagados(filtros?: FiltrosPedidosVentas): Promise<ListadoPedidosVentasRespuesta>;
  obtenerPedido(idPedido: number): Promise<PedidoPagadoVentas>;
}
