import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClienteVentasHttp,
  ClienteVentasSimulado,
  VentasError,
  crearClienteVentas,
  type PedidoPagadoVentas,
} from './index.js';

function respuestaJson(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const PEDIDO_DEMO: PedidoPagadoVentas = {
  id_pedido: 16,
  estado: 'pagada',
  fecha_pedido: '2026-11-15',
  pagado_en: '2026-11-15T01:10:55.633Z',
  monto_total: 80000,
  metodo_pago: 'tarjeta',
  observaciones: '',
  cliente: {
    id_cliente: 1,
    nombre: 'Cliente Demo 1',
    rut: '11.111.111-1',
    telefono: '+56 9 1111 1111',
  },
  direccion_entrega: {
    calle: 'Balmaceda 1234',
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
};

describe('Cliente Ventas (HTTP y Simulado)', () => {
  it('crearClienteVentas sin VENTAS_API_URL rechaza sin datos mock y con URL usa el real', async () => {
    const sinUrl = crearClienteVentas({ VENTAS_API_URL: '' });
    assert.equal(sinUrl.modo, 'real');
    assert.equal((await sinUrl.verificarConexion()).ok, false);
    await assert.rejects(() => sinUrl.listarPedidosPagados(), VentasError);

    const sim = crearClienteVentas({ VENTAS_MODO: 'simulado' });
    assert.equal(sim.modo, 'simulado');

    const real = crearClienteVentas({
      VENTAS_API_URL: 'http://localhost:5000',
      VENTAS_API_KEY: 'clave-demo',
    });
    assert.equal(real.modo, 'real');
  });

  it('ClienteVentasHttp envia Authorization Bearer, normaliza prefijo y aplica filtros', async () => {
    const llamadas: Array<{ url: string; headers: unknown }> = [];
    const fetchMock: typeof fetch = async (input, init) => {
      llamadas.push({ url: String(input), headers: init?.headers });
      return respuestaJson(200, {
        success: true,
        total: 1,
        limit: 200,
        offset: 0,
        pedidos: [PEDIDO_DEMO],
      });
    };

    // Probar también que si baseUrl ya trae /api/integracion/logistica no lo duplica
    const cliente = new ClienteVentasHttp({
      baseUrl: 'http://localhost:5000/api/integracion/logistica/',
      apiKey: 'mi-api-key',
      fetchFn: fetchMock,
    });

    const res = await cliente.listarPedidosPagados({
      desde: '2026-11-01T00:00:00Z',
      limit: 200,
      offset: 0,
      productos: true,
    });

    assert.equal(res.total, 1);
    assert.equal(res.pedidos[0].id_pedido, 16);
    assert.equal(llamadas.length, 1);
    assert.equal(
      llamadas[0].url,
      'http://localhost:5000/api/integracion/logistica/pedidos?estado=pagada&desde=2026-11-01T00%3A00%3A00Z&limit=200&offset=0&productos=true'
    );
    assert.equal((llamadas[0].headers as Record<string, string>).Authorization, 'Bearer mi-api-key');
  });

  it('ClienteVentasHttp consulta /api/health en verificarConexion', async () => {
    let urlLlamada = '';
    const cliente = new ClienteVentasHttp({
      baseUrl: 'http://localhost:5000',
      apiKey: 'clave',
      fetchFn: async (input) => {
        urlLlamada = String(input);
        return respuestaJson(200, { status: 'ok', logisticaOrders: 'postgres' });
      },
    });

    const estado = await cliente.verificarConexion();
    assert.equal(urlLlamada, 'http://localhost:5000/api/health');
    assert.equal(estado.ok, true);
    assert.equal(estado.modo, 'real');
    assert.equal(estado.logisticaOrders, 'postgres');
  });

  it('ClienteVentasHttp traduce 401, 404 y 503 INTEGRATION_NOT_CONFIGURED a VentasError', async () => {
    const c401 = new ClienteVentasHttp({
      baseUrl: 'http://localhost:5000',
      apiKey: 'mala',
      fetchFn: async () => respuestaJson(401, { code: 'UNAUTHENTICATED', error: 'Token inválido' }),
    });
    await assert.rejects(
      () => c401.listarPedidosPagados(),
      (err: unknown) => err instanceof VentasError && err.tipo === 'NO_AUTORIZADO' && err.status === 401
    );

    const c404 = new ClienteVentasHttp({
      baseUrl: 'http://localhost:5000',
      apiKey: 'ok',
      fetchFn: async () => respuestaJson(404, { code: 'ORDER_NOT_FOUND', error: 'No existe' }),
    });
    await assert.rejects(
      () => c404.obtenerPedido(999),
      (err: unknown) => err instanceof VentasError && err.tipo === 'NO_ENCONTRADO' && err.status === 404
    );

    const c503 = new ClienteVentasHttp({
      baseUrl: 'http://localhost:5000',
      apiKey: 'ok',
      fetchFn: async () =>
        respuestaJson(503, { code: 'INTEGRATION_NOT_CONFIGURED', error: 'Clave vacía' }),
    });
    await assert.rejects(
      () => c503.listarPedidosPagados(),
      (err: unknown) => err instanceof VentasError && err.tipo === 'NO_CONFIGURADO' && err.status === 503
    );
  });

  it('ClienteVentasSimulado soporta filtros desde, productos=false y paginacion', async () => {
    const sim = new ClienteVentasSimulado([
      { ...PEDIDO_DEMO, id_pedido: 10, pagado_en: '2026-12-01T10:00:00.000Z' },
      { ...PEDIDO_DEMO, id_pedido: 11, pagado_en: '2026-12-05T10:00:00.000Z' },
      { ...PEDIDO_DEMO, id_pedido: 12, estado: 'pendiente', pagado_en: null },
    ]);

    const res = await sim.listarPedidosPagados({
      desde: '2026-12-02T00:00:00.000Z',
      productos: false,
    });

    assert.equal(res.total, 1);
    assert.equal(res.pedidos[0].id_pedido, 11);
    assert.equal(res.pedidos[0].productos, undefined);

    const detalle = await sim.obtenerPedido(12);
    assert.equal(detalle.estado, 'pendiente');
  });
});
