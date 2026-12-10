import { VentasError } from './errores.js';
import type {
  ClienteVentas,
  EstadoConexionVentas,
  FiltrosPedidosVentas,
  ListadoPedidosVentasRespuesta,
  PedidoPagadoVentas,
} from './tipos.js';

const PEDIDOS_SIMULADOS_BASE: PedidoPagadoVentas[] = [
  {
    id_pedido: 16,
    estado: 'pagada',
    fecha_pedido: '2026-12-08',
    pagado_en: '2026-12-08T14:20:00.000Z',
    monto_total: 80000,
    metodo_pago: 'tarjeta',
    observaciones: '',
    cliente: {
      id_cliente: 1,
      nombre: 'Camila Morales',
      rut: '18.456.789-2',
      telefono: '+56 9 8111 2233',
    },
    direccion_entrega: {
      calle: 'Av. Balmaceda 1234',
      numero: null,
      depto: null,
      referencia: null,
      comuna: 'La Serena',
      region: 'Coquimbo',
    },
    envio_seleccionado: { transportista_id: null, servicio_id: null },
    productos: [
      {
        id_producto: 2,
        sku: '60473-1',
        nombre: 'The City Tower',
        cantidad: 1,
        precio_unitario: 80000,
      },
    ],
  },
  {
    id_pedido: 17,
    estado: 'pagada',
    fecha_pedido: '2026-12-09',
    pagado_en: '2026-12-09T18:45:10.000Z',
    monto_total: 159980,
    metodo_pago: 'transferencia',
    observaciones: 'Entregar en conserjería',
    cliente: {
      id_cliente: 2,
      nombre: 'Matías Rojas',
      rut: '19.222.333-4',
      telefono: '+56 9 7222 3344',
    },
    direccion_entrega: {
      calle: 'Costanera Peñuelas 890 Depto 402',
      numero: null,
      depto: null,
      referencia: null,
      comuna: 'Coquimbo',
      region: 'Coquimbo',
    },
    envio_seleccionado: { transportista_id: null, servicio_id: null },
    productos: [
      {
        id_producto: 1,
        sku: '75192-1',
        nombre: 'Millennium Falcon UCS',
        cantidad: 1,
        precio_unitario: 159980,
      },
    ],
  },
];

/**
 * Cliente simulado de Ventas cuando VENTAS_API_URL está vacía.
 * Permite desarrollar y probar el flujo completo sin levantar el backend de Ventas.
 */
export class ClienteVentasSimulado implements ClienteVentas {
  readonly modo = 'simulado' as const;
  private readonly pedidos: PedidoPagadoVentas[];

  constructor(pedidosIniciales?: PedidoPagadoVentas[]) {
    this.pedidos = (pedidosIniciales ?? PEDIDOS_SIMULADOS_BASE).map((p) => structuredClone(p));
  }

  async verificarConexion(): Promise<EstadoConexionVentas> {
    return {
      modo: this.modo,
      ok: true,
      url: null,
      latencia_ms: 0,
      logisticaOrders: 'mock',
    };
  }

  async listarPedidosPagados(
    filtros: FiltrosPedidosVentas = {}
  ): Promise<ListadoPedidosVentasRespuesta> {
    const limit = Math.min(200, Math.max(1, filtros.limit ?? 50));
    const offset = Math.max(0, filtros.offset ?? 0);
    const incluirProductos = filtros.productos !== false;

    const desdeMs = filtros.desde ? Date.parse(filtros.desde) : null;
    const hastaMs = filtros.hasta ? Date.parse(filtros.hasta) : null;

    const filtrados = this.pedidos
      .filter((p) => p.estado.toLowerCase() === 'pagada')
      .filter((p) => {
        if (desdeMs !== null && Number.isFinite(desdeMs)) {
          if (!p.pagado_en || Date.parse(p.pagado_en) < desdeMs) return false;
        }
        if (hastaMs !== null && Number.isFinite(hastaMs)) {
          if (!p.pagado_en || Date.parse(p.pagado_en) >= hastaMs) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (a.pagado_en && b.pagado_en) {
          const cmp = a.pagado_en.localeCompare(b.pagado_en);
          if (cmp !== 0) return cmp;
        } else if (a.pagado_en) {
          return -1;
        } else if (b.pagado_en) {
          return 1;
        }
        return a.id_pedido - b.id_pedido;
      });

    const pagina = filtrados.slice(offset, offset + limit).map((p) => {
      const copia = structuredClone(p);
      if (!incluirProductos) delete copia.productos;
      return copia;
    });

    return {
      success: true,
      total: filtrados.length,
      limit,
      offset,
      pedidos: pagina,
    };
  }

  async obtenerPedido(idPedido: number): Promise<PedidoPagadoVentas> {
    const encontrado = this.pedidos.find((p) => p.id_pedido === idPedido);
    if (!encontrado) {
      throw new VentasError({
        tipo: 'NO_ENCONTRADO',
        mensaje: `Pedido ${idPedido} no encontrado en Ventas`,
        ruta: `/api/integracion/logistica/pedidos/${idPedido}`,
        status: 404,
        codigo: 'ORDER_NOT_FOUND',
      });
    }
    return structuredClone(encontrado);
  }
}
