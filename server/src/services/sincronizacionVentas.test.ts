import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ClienteVentasSimulado,
  VentasError,
  type ClienteVentas,
  type PedidoPagadoVentas,
} from '../integrations/ventas/index.js';
import { soloOtsDeVentas, type CrearOtDesdePedidoVentasData } from '../repositories/logistica.repository.js';
import { SincronizacionVentasService } from './sincronizacionVentas.service.js';
import { ValidationError } from './errores.js';

function crearPedidoBase(overrides: Partial<PedidoPagadoVentas> = {}): PedidoPagadoVentas {
  return {
    id_pedido: 16,
    estado: 'pagada',
    fecha_pedido: '2026-12-09',
    pagado_en: '2026-12-09T15:00:00.000Z',
    monto_total: 80000,
    metodo_pago: 'tarjeta',
    observaciones: 'Dejar en portería',
    cliente: {
      id_cliente: 1,
      nombre: 'Camila Morales',
      rut: '18.111.222-3',
      telefono: '+56 9 1111 1111',
    },
    direccion_entrega: {
      calle: 'Balmaceda 1234',
      numero: null,
      depto: null,
      referencia: null,
      comuna: 'la serena',
      region: 'Coquimbo',
    },
    envio_seleccionado: { transportista_id: null, servicio_id: null },
    productos: [
      {
        id_producto: 2,
        sku: '60473-1',
        nombre: 'The City Tower',
        cantidad: 2,
        precio_unitario: 40000,
      },
    ],
    ...overrides,
  };
}

function crearRepoEnMemoria() {
  const otsPorPedido = new Map<number, { id: string; id_pedido: number; estado: string }>();
  const creaciones: CrearOtDesdePedidoVentasData[] = [];

  const repo = {
    async getComunas() {
      return [
        { id: 101, nombre: 'La Serena', region_id: 5, region: { id: 5, nombre: 'Coquimbo' } },
        { id: 102, nombre: 'Coquimbo', region_id: 5, region: { id: 5, nombre: 'Coquimbo' } },
      ];
    },
    async findOtPorPedidoId(idPedido: number) {
      return otsPorPedido.get(idPedido) ?? null;
    },
    async crearOtDesdePedidoVentas(data: CrearOtDesdePedidoVentasData) {
      const previa = otsPorPedido.get(data.id_pedido);
      if (previa) return { creada: false, ot: previa };
      creaciones.push(data);
      const ot = { id: data.ot_id, id_pedido: data.id_pedido, estado: data.estado };
      otsPorPedido.set(data.id_pedido, ot);
      return { creada: true, ot };
    },
  };

  return { repo: repo as any, creaciones, otsPorPedido };
}

function crearOperadoresMock(disponibles = [
  { id_empleado: 23, nombre: 'Maximo Sazo', cargo: 'Operador', rol: 'OPERADOR_DESPACHO' as const, ausente_hoy: false },
  { id_empleado: 22, nombre: 'Maximiliano Pizarro', cargo: 'Coordinador', rol: 'COORDINADOR_LOGISTICA' as const, ausente_hoy: false },
]) {
  return {
    async validarOperador(id: number) {
      const encontrado = disponibles.find((o) => o.id_empleado === id && !o.ausente_hoy);
      if (!encontrado) throw new ValidationError(`Operador ${id} no disponible`, 422);
      return { id_empleado: encontrado.id_empleado, nombre_operador: encontrado.nombre };
    },
    async listarOperadores() {
      return disponibles.filter((o) => !o.ausente_hoy);
    },
  } as any;
}

describe('SincronizacionVentasService (pull idempotente Ventas -> Logística)', () => {
  it('importa pedidos pagados, adapta direccion texto libre (numero S/N) y respeta idempotencia', async () => {
    const { repo, creaciones } = crearRepoEnMemoria();
    const cliente = new ClienteVentasSimulado([
      crearPedidoBase({ id_pedido: 16 }),
      crearPedidoBase({
        id_pedido: 17,
        pagado_en: '2026-12-10T10:00:00.000Z',
        direccion_entrega: {
          calle: 'Costanera 450',
          numero: null,
          depto: 'Depto 4B',
          referencia: null,
          comuna: 'Coquimbo',
          region: 'Coquimbo',
        },
      }),
    ]);

    const service = new SincronizacionVentasService(repo, cliente, crearOperadoresMock());

    // Primer barrido: crea 2 OTs
    const r1 = await service.sincronizarPedidosPagados({ usuario_sesion_id_empleado: 23 });
    assert.equal(r1.consultados, 2);
    assert.equal(r1.creadas.length, 2);
    assert.equal(r1.omitidos_existentes.length, 0);
    assert.equal(r1.rechazados.length, 0);
    assert.equal(r1.ultimo_pagado_en, '2026-12-10T10:00:00.000Z');

    assert.equal(creaciones[0].ot_id, 'OT-V-16');
    assert.equal(creaciones[0].direccion.comuna_id, 101);
    assert.equal(creaciones[0].direccion.calle, 'Balmaceda 1234');
    assert.equal(creaciones[0].direccion.numero, 'S/N');
    assert.equal(creaciones[0].direccion.referencia, 'Dejar en portería');
    assert.equal(creaciones[0].id_operador, 23);
    assert.equal(creaciones[0].estado, 'CERRADO');
    assert.equal(creaciones[0].detalles[0].cant_recolectada, 2);

    // Segundo barrido con los mismos pedidos: 0 nuevas, 2 omitidas por id_pedido
    const r2 = await service.sincronizarPedidosPagados({ usuario_sesion_id_empleado: 23 });
    assert.equal(r2.creadas.length, 0);
    assert.equal(r2.omitidos_existentes.length, 2);
    assert.equal(creaciones.length, 2);
  });

  it('rechaza pedidos con comuna no registrada o sin productos sin detener el resto del lote', async () => {
    const { repo } = crearRepoEnMemoria();
    const cliente = new ClienteVentasSimulado([
      crearPedidoBase({
        id_pedido: 20,
        direccion_entrega: {
          calle: 'Calle Sin Comuna',
          numero: null,
          depto: null,
          referencia: null,
          comuna: 'Punta Arenas Inexistente',
          region: 'Magallanes',
        },
      }),
      crearPedidoBase({ id_pedido: 21, productos: [] }),
      crearPedidoBase({ id_pedido: 22 }),
    ]);

    const service = new SincronizacionVentasService(repo, cliente, crearOperadoresMock());
    const res = await service.sincronizarPedidosPagados();

    assert.equal(res.consultados, 3);
    assert.equal(res.creadas.length, 1);
    assert.equal(res.creadas[0].id_pedido, 22);
    assert.equal(res.rechazados.length, 2);
    assert.match(res.rechazados[0].motivo, /Punta Arenas Inexistente/);
    assert.match(res.rechazados[1].motivo, /productos válidos/);
  });

  it('soporta estado_inicial PENDIENTE (cant_recolectada = 0) y respaldo a operador disponible', async () => {
    const { repo, creaciones } = crearRepoEnMemoria();
    const cliente = new ClienteVentasSimulado([crearPedidoBase({ id_pedido: 30 })]);
    const service = new SincronizacionVentasService(repo, cliente, crearOperadoresMock());

    // Usuario 999 (ej. Administrador global sin rol LOG_DESPACHO) -> asigna automáticamente a #23 disponible
    const res = await service.sincronizarPedidosPagados({
      usuario_sesion_id_empleado: 999,
      estado_inicial: 'PENDIENTE',
    });

    assert.equal(res.creadas.length, 1);
    assert.equal(creaciones[0].id_operador, 23);
    assert.equal(creaciones[0].estado, 'PENDIENTE');
    assert.equal(creaciones[0].detalles[0].cant_recolectada, 0);
  });

  it('traduce errores HTTP de Ventas a códigos de estado claros (502 si 401, 503 si caído)', async () => {
    const { repo } = crearRepoEnMemoria();
    const cliente401: ClienteVentas = {
      modo: 'real',
      verificarConexion: async () => ({ modo: 'real', ok: false, url: 'http://localhost:5000', latencia_ms: 5 }),
      listarPedidosPagados: async () => {
        throw new VentasError({ tipo: 'NO_AUTORIZADO', mensaje: 'API key rechazada', ruta: '/pedidos', status: 401 });
      },
      obtenerPedido: async () => crearPedidoBase(),
    };

    const s1 = new SincronizacionVentasService(repo, cliente401, crearOperadoresMock());
    await assert.rejects(
      () => s1.sincronizarPedidosPagados(),
      (err: unknown) => err instanceof ValidationError && err.statusCode === 502
    );

    const s2 = new SincronizacionVentasService(repo, new ClienteVentasSimulado([]), crearOperadoresMock());
    await assert.rejects(
      () => s2.sincronizarPedidosPagados({ desde: 'fecha-mala' }),
      (err: unknown) => err instanceof ValidationError && err.statusCode === 400
    );
  });

  it('pagina automáticamente cuando Ventas devuelve total mayor al tamaño de lote', async () => {
    const { repo } = crearRepoEnMemoria();
    let paginasSolicitadas = 0;
    const clientePaginado: ClienteVentas = {
      modo: 'real',
      verificarConexion: async () => ({ modo: 'real', ok: true, url: 'http://localhost:5000', latencia_ms: 1 }),
      listarPedidosPagados: async (filtros) => {
        paginasSolicitadas++;
        if ((filtros?.offset ?? 0) === 0) {
          return {
            success: true,
            total: 2,
            limit: 1,
            offset: 0,
            pedidos: [crearPedidoBase({ id_pedido: 41 })],
          };
        }
        return {
          success: true,
          total: 2,
          limit: 1,
          offset: 1,
          pedidos: [crearPedidoBase({ id_pedido: 42 })],
        };
      },
      obtenerPedido: async () => crearPedidoBase(),
    };

    const service = new SincronizacionVentasService(repo, clientePaginado, crearOperadoresMock());
    const res = await service.sincronizarPedidosPagados();
    assert.equal(paginasSolicitadas, 2);
    assert.equal(res.creadas.length, 2);
  });

  it('sincronizarAutomatica respeta cooldown, deduplica llamadas concurrentes e importa pedidos con pagado_en null', async () => {
    const { repo, creaciones } = crearRepoEnMemoria();
    let llamadasVentas = 0;

    const cliente: ClienteVentas = {
      modo: 'real',
      verificarConexion: async () => ({ modo: 'real', ok: true, url: 'http://localhost:5000', latencia_ms: 1 }),
      listarPedidosPagados: async (filtros) => {
        llamadasVentas++;
        // La sincronización automática consulta sin filtro `desde` para incluir pedidos con pagado_en = null
        assert.equal(filtros?.desde, undefined);
        await new Promise((r) => setTimeout(r, 15));
        return {
          success: true,
          total: 1,
          limit: 200,
          offset: 0,
          pedidos: [crearPedidoBase({ id_pedido: 55, pagado_en: null })],
        };
      },
      obtenerPedido: async () => crearPedidoBase({ id_pedido: 55, pagado_en: null }),
    };

    const service = new SincronizacionVentasService(repo, cliente, crearOperadoresMock());

    // Dos llamadas concurrentes comparten una sola petición HTTP a Ventas (single-flight)
    const [r1, r2] = await Promise.all([
      service.sincronizarAutomatica({ cooldownMs: 10_000 }),
      service.sincronizarAutomatica({ cooldownMs: 10_000 }),
    ]);
    assert.equal(llamadasVentas, 1);
    assert.equal(r1?.creadas.length, 1);
    assert.equal(r1?.creadas[0].ot_id, 'OT-V-55');
    assert.equal(r2?.creadas[0].ot_id, 'OT-V-55');
    // Cuando pagado_en es null, usa fecha_pedido como fecha_creacion en vez de "ahora"
    assert.equal(creaciones[0].fecha_creacion?.toISOString().slice(0, 10), '2026-12-09');

    // Dentro del cooldown no vuelve a llamar a Ventas
    const r3 = await service.sincronizarAutomatica({ cooldownMs: 10_000 });
    assert.equal(r3, null);
    assert.equal(llamadasVentas, 1);

    // Con forzar=true vuelve a consultar e idempotencia omite el ya existente
    const r4 = await service.sincronizarAutomatica({ forzar: true, cooldownMs: 10_000 });
    assert.equal(llamadasVentas, 2);
    assert.equal(r4?.creadas.length, 0);
    assert.equal(r4?.omitidos_existentes.length, 1);
  });

  it('soloOtsDeVentas es false por defecto y solo se activa con VENTAS_SOLO_OTS_REALES=true|1|si', () => {
    assert.equal(soloOtsDeVentas({}), false);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: '' }), false);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: 'false' }), false);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: '0' }), false);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: 'true' }), true);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: ' TRUE ' }), true);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: '1' }), true);
    assert.equal(soloOtsDeVentas({ VENTAS_SOLO_OTS_REALES: 'si' }), true);
  });
});
