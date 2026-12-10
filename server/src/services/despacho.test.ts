import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LogisticaService, ValidationError } from './logistica.service.js';
import { LogisticaController } from '../controllers/logistica.controller.js';
import {
  ClienteInventarioSimulado,
  InventarioError,
  type ClienteInventario,
  type DespachoInventarioInput,
  type ReservaPedidoInventario,
} from '../integrations/inventario/index.js';

// ---------------------------------------------------------------------------
// Repositorio falso en memoria con lo que usa el flujo de despacho
// ---------------------------------------------------------------------------
function crearRepositorio(ot: any) {
  const guias = new Map<string, any>();
  let creadas = 0;
  const repo = {
    guias,
    get creadas() {
      return creadas;
    },
    async getOtById(id: string) {
      return id === ot.id ? ot : null;
    },
    async getGuiasPorOt(otId: string) {
      return [...guias.values()].filter((g) => g.ot_id === otId).map((g) => ({ id: g.id, estado_actual: g.estado_actual }));
    },
    async getTransportistaById(id: number) {
      return { id, nombre: 'Chilexpress', factor_volumetrico_default: 5000 };
    },
    async getServicioById(id: number) {
      return { id, transportista_id: 1 };
    },
    async getCoberturaActiva() {
      return { vigente: true };
    },
    async getTarifa() {
      return null;
    },
    async emitirGuiaTransaccional(data: any) {
      creadas++;
      const guia = {
        id: data.guia_id,
        ot_id: data.ot_id,
        num_seguimiento: data.num_seguimiento,
        estado_actual: data.estado_inicial,
        eventos: [{ estado: data.estado_inicial, observacion: 'creada', responsable: data.responsable }],
        ot,
      };
      guias.set(guia.id, guia);
      return guia;
    },
    async getGuiaById(id: string) {
      return guias.get(id) ?? null;
    },
    async registrarEventoTracking(id: string, estado: string, responsable: any, observacion: string) {
      const guia = guias.get(id);
      if (!guia) throw new Error(`La guía ${id} no fue encontrada.`);
      const nuevoEvento = { estado, observacion, responsable };
      guia.eventos.push(nuevoEvento);
      guia.estado_actual = estado;
      return { nuevoEvento, guia };
    },
  };
  return repo;
}

/** Cliente simulado que además registra los despachos enviados y puede fallar a pedido */
class InventarioEspia extends ClienteInventarioSimulado {
  enviados: DespachoInventarioInput[] = [];
  fallarDespacho: InventarioError | null = null;
  fallarReserva: InventarioError | null = null;

  async obtenerReserva(idPedido: number): Promise<ReservaPedidoInventario> {
    if (this.fallarReserva) throw this.fallarReserva;
    return super.obtenerReserva(idPedido);
  }

  async registrarDespacho(input: DespachoInventarioInput) {
    this.enviados.push(structuredClone(input));
    if (this.fallarDespacho) throw this.fallarDespacho;
    return super.registrarDespacho(input);
  }
}

const caido = () =>
  new InventarioError({ tipo: 'TIMEOUT', mensaje: 'Inventario no respondió en 8000 ms', ruta: '/movimientos/despacho' });

function otBase(overrides: Partial<any> = {}) {
  return {
    id: 'OT-4091',
    id_pedido: 10294,
    id_operador: 23,
    estado: 'CERRADO',
    direccion_id: 1,
    direccion: { comuna_id: 1 },
    detalles: [
      { id: 1, id_producto: 75192, cant_solicitada: 1, cant_recolectada: 1 },
      { id: 2, id_producto: 10294, cant_solicitada: 2, cant_recolectada: 2 },
    ],
    ...overrides,
  };
}

const SOLICITUD = {
  ot_id: 'OT-4091',
  transportista_id: 1,
  servicio_id: 1,
  bultos: [{ largo_cm: 50, alto_cm: 40, ancho_cm: 30, peso_real_kg: 5 }],
};

/** Usuario de la sesión (req.usuario): el empleado real #23 */
const RESPONSABLE = { id_empleado: 23, nombre: 'Maximo Sazo' };
/** Otro usuario de la sesión, para ver que cada evento guarda a quien lo registró */
const COORDINADOR = { id_empleado: 22, nombre: 'Maximiliano Pizarro' };

async function esperarError(promesa: Promise<unknown>, status: number, texto?: RegExp) {
  try {
    await promesa;
  } catch (err) {
    assert.ok(err instanceof ValidationError, `se esperaba ValidationError y llegó ${err}`);
    assert.equal(err.statusCode, status, err.message);
    if (texto) assert.match(err.message, texto);
    return;
  }
  assert.fail('se esperaba un error');
}

// ---------------------------------------------------------------------------
describe('Despacho con Inventario (Fase 3)', () => {
  let inventario: InventarioEspia;

  beforeEach(() => {
    inventario = new InventarioEspia();
  });

  const servicio = (repo: any, cliente: ClienteInventario = inventario) => new LogisticaService(repo, cliente);

  it('OT CERRADA: crea la guía, Inventario confirma y queda en "Preparado"', async () => {
    const repo = crearRepositorio(otBase());
    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);

    assert.equal(res.inventario.ok, true);
    assert.equal(res.guia.estado_actual, 'Preparado');
    assert.deepEqual(res.guia.eventos.map((e: any) => e.estado), ['Pendiente de stock', 'Preparado']);

    const enviado = inventario.enviados[0];
    assert.equal(enviado.id_despacho, res.guia.id);
    assert.equal(enviado.id_pedido, 10294);
    assert.equal(enviado.id_empleado, RESPONSABLE.id_empleado, 'a nombre de quien emite la guía');
    assert.deepEqual(enviado.lineas, [
      { id_producto: 75192, cantidad: 1 },
      { id_producto: 10294, cantidad: 2 },
    ]);
  });

  it('el egreso va a nombre del empleado que despacha (sesión), no del operador de picking de la OT', async () => {
    const repo = crearRepositorio(otBase({ id_operador: 90003 }));
    await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    assert.equal(inventario.enviados[0].id_empleado, RESPONSABLE.id_empleado);
  });

  it('el reintento de stock usa al empleado que reintenta, aunque sea otro que el que emitió', async () => {
    const repo = crearRepositorio(otBase({ id_operador: 90003 }));
    inventario.fallarDespacho = caido();
    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    inventario.fallarDespacho = null;

    await servicio(repo).reintentarConfirmacionStock(res.guia.id, COORDINADOR);
    assert.equal(inventario.enviados[0].id_empleado, RESPONSABLE.id_empleado, 'primer intento: quien emitió');
    assert.equal(inventario.enviados[1].id_empleado, COORDINADOR.id_empleado, 'reintento: quien reintenta');
  });

  it('OT PARCIAL: se puede emitir y envía lo recolectado tal cual, incluso 0 (bug #11)', async () => {
    const repo = crearRepositorio(
      otBase({
        estado: 'PARCIAL',
        detalles: [
          { id: 1, id_producto: 75192, cant_solicitada: 1, cant_recolectada: 1 },
          { id: 2, id_producto: 10294, cant_solicitada: 2, cant_recolectada: 0 },
        ],
      })
    );
    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);

    assert.equal(res.inventario.ok, true);
    assert.ok(res.inventario.id_movimiento_liberacion, 'Inventario libera lo no recolectado');
    assert.deepEqual(inventario.enviados[0].lineas, [
      { id_producto: 75192, cantidad: 1 },
      { id_producto: 10294, cantidad: 0 },
    ]);
  });

  it('suma líneas repetidas del mismo producto (Inventario no acepta productos repetidos)', async () => {
    const repo = crearRepositorio(
      otBase({
        detalles: [
          { id: 1, id_producto: 75192, cant_solicitada: 1, cant_recolectada: 1 },
          { id: 2, id_producto: 75192, cant_solicitada: 2, cant_recolectada: 2 },
        ],
      })
    );
    await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    assert.deepEqual(inventario.enviados[0].lineas, [{ id_producto: 75192, cantidad: 3 }]);
  });

  it('rechaza OT que no está CERRADO ni PARCIAL, sin crear guía', async () => {
    const repo = crearRepositorio(otBase({ estado: 'EN_PROCESO' }));
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 422, /CERRADO o PARCIAL/);
    assert.equal(repo.creadas, 0);
  });

  it('rechaza OT sin unidades recolectadas', async () => {
    const repo = crearRepositorio(
      otBase({ estado: 'PARCIAL', detalles: [{ id: 1, id_producto: 75192, cant_solicitada: 1, cant_recolectada: 0 }] })
    );
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 422, /recolectadas/);
    assert.equal(repo.creadas, 0);
  });

  it('un pedido, una guía: la segunda emisión se bloquea sin llamar a Inventario', async () => {
    const repo = crearRepositorio(otBase());
    await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 409, /una sola guía/);
    assert.equal(repo.creadas, 1);
    assert.equal(inventario.enviados.length, 1);
  });

  it('pedido sin reserva en Inventario: 422 y no se crea la guía', async () => {
    inventario = new InventarioEspia({ pedidosSinReserva: [10294] });
    const repo = crearRepositorio(otBase());
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 422, /no tiene una reserva/);
    assert.equal(repo.creadas, 0);
  });

  it('reserva que no está PENDIENTE: 409 y no se crea la guía', async () => {
    inventario = new InventarioEspia({
      reservas: [{ id_pedido: 10294, id_movimiento: 1, estado: 'ANULADO', fecha_registro: '', lineas: [] }],
    });
    const repo = crearRepositorio(otBase());
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 409, /ANULADO/);
    assert.equal(repo.creadas, 0);
  });

  it('Inventario caído al consultar la reserva: 503 y no se crea la guía', async () => {
    inventario.fallarReserva = caido();
    const repo = crearRepositorio(otBase());
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 503, /Intente más tarde/);
    assert.equal(repo.creadas, 0);
  });

  it('Inventario falla al confirmar: la guía queda en "Error de stock" y el reintento la deja "Preparado"', async () => {
    const repo = crearRepositorio(otBase());
    inventario.fallarDespacho = caido();

    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    assert.equal(res.inventario.ok, false);
    assert.equal(res.inventario.reintentable, true);
    assert.equal(res.guia.estado_actual, 'Error de stock');
    assert.match(res.mensaje, /Error de stock/);

    // Mientras espera a Inventario no se registran eventos de transporte ni se emite otra guía
    await esperarError(servicio(repo).registrarEventoTracking(res.guia.id, 'Despachado', RESPONSABLE, 'x'), 409);
    await esperarError(servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE), 409, /Reintente/);

    // Inventario vuelve: el reintento confirma el egreso
    inventario.fallarDespacho = null;
    const reintento = await servicio(repo).reintentarConfirmacionStock(res.guia.id, RESPONSABLE);
    assert.equal(reintento.inventario.ok, true);
    assert.equal(reintento.guia.estado_actual, 'Preparado');
    assert.equal(inventario.enviados.length, 2);
    assert.equal(inventario.enviados[1].id_despacho, res.guia.id, 'se reintenta con la misma guía');
  });

  it('no reintenta guías que ya están confirmadas', async () => {
    const repo = crearRepositorio(otBase());
    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    await esperarError(servicio(repo).reintentarConfirmacionStock(res.guia.id, RESPONSABLE), 409, /solo se reintentan/);
  });

  it('los estados de stock no se registran a mano en la bitácora', async () => {
    const repo = crearRepositorio(otBase());
    const res = await servicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    await esperarError(
      servicio(repo).registrarEventoTracking(res.guia.id, 'Error de stock', RESPONSABLE, 'x'),
      400,
      /lo asigna el sistema/
    );
  });
});

// ---------------------------------------------------------------------------
describe('Responsable de la bitácora: siempre el usuario de la sesión (Fase 4)', () => {
  const nuevoServicio = (repo: any, inv: InventarioEspia = new InventarioEspia()) => new LogisticaService(repo, inv);

  it('emitir: el evento inicial y el de stock guardan a quien emitió la guía', async () => {
    const repo = crearRepositorio(otBase());
    const res = await nuevoServicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    const eventos = res.guia.eventos;
    assert.equal(eventos.length, 2, 'evento inicial + confirmación de Inventario');
    for (const ev of eventos) assert.deepEqual(ev.responsable, RESPONSABLE);
  });

  it('un usuario_responsable en el body se ignora', async () => {
    const repo = crearRepositorio(otBase());
    const conTextoLibre = { ...SOLICITUD, usuario_responsable: 'Otra persona' } as any;
    const res = await nuevoServicio(repo).emitirGuia(conTextoLibre, RESPONSABLE);
    assert.ok(res.guia.eventos.every((ev: any) => ev.responsable.nombre === 'Maximo Sazo'));
  });

  it('cada evento guarda a quien lo registró (reintento y evento manual por otra persona)', async () => {
    const repo = crearRepositorio(otBase());
    const inv = new InventarioEspia();
    inv.fallarDespacho = caido();
    const res = await nuevoServicio(repo, inv).emitirGuia(SOLICITUD, RESPONSABLE);
    inv.fallarDespacho = null;

    const reintento = await nuevoServicio(repo, inv).reintentarConfirmacionStock(res.guia.id, COORDINADOR);
    assert.deepEqual(reintento.guia.eventos.at(-1).responsable, COORDINADOR);

    const manual = await nuevoServicio(repo, inv).registrarEventoTracking(res.guia.id, 'Despachado', COORDINADOR, 'Retirado por el courier');
    assert.deepEqual(manual.nuevoEvento.responsable, COORDINADOR);
    assert.deepEqual(res.guia.eventos[0].responsable, RESPONSABLE, 'el evento inicial sigue siendo de quien emitió');
  });

  it('sin usuario identificado → 401 y no se crea la guía ni se llama a Inventario', async () => {
    const repo = crearRepositorio(otBase());
    const inv = new InventarioEspia();
    for (const sinUsuario of [undefined, null, { id_empleado: 0, nombre: 'X' }, { id_empleado: 23, nombre: '  ' }, { nombre: 'Maximo Sazo' }]) {
      await esperarError(nuevoServicio(repo, inv).emitirGuia(SOLICITUD, sinUsuario as any), 401, /No se pudo identificar/);
    }
    assert.equal(inv.enviados.length, 0);
  });

  it('registrar evento o reintentar sin usuario identificado → 401', async () => {
    const repo = crearRepositorio(otBase());
    const res = await nuevoServicio(repo).emitirGuia(SOLICITUD, RESPONSABLE);
    await esperarError(nuevoServicio(repo).registrarEventoTracking(res.guia.id, 'Despachado', undefined as any, 'x'), 401);
    await esperarError(nuevoServicio(repo).reintentarConfirmacionStock(res.guia.id, null as any), 401);
  });
});

// ---------------------------------------------------------------------------
describe('Controlador: el responsable sale de req.usuario, nunca del body (Fase 4)', () => {
  /** Servicio espía: guarda con qué argumentos lo llama el controlador */
  function servicioEspia() {
    const llamadas: Record<string, any[]> = {};
    const anotar = (nombre: string) => async (...args: any[]) => {
      llamadas[nombre] = args;
      return { mensaje: 'ok', guia: { id: 'GD-1', eventos: [] }, inventario: { ok: true } };
    };
    return {
      llamadas,
      servicio: { emitirGuia: anotar('emitirGuia'), reintentarConfirmacionStock: anotar('reintentar'), registrarEventoTracking: anotar('evento') } as any,
    };
  }
  const resFalso = () => {
    const r: any = { statusCode: 200, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: any) => { r.body = b; return r; };
    return r;
  };
  const usuarioSesion = { id_empleado: 23, nombre: 'Maximo Sazo', rol: 'OPERADOR_DESPACHO' };

  it('emitir: descarta usuario_responsable del body y pasa el usuario de la sesión', async () => {
    const { llamadas, servicio } = servicioEspia();
    const ctrl = new LogisticaController(servicio, {} as any);
    const req: any = { usuario: usuarioSesion, body: { ...SOLICITUD, usuario_responsable: 'Otra persona' } };
    await ctrl.emitirGuia(req, resFalso());
    const [payload, responsable] = llamadas.emitirGuia;
    assert.ok(!('usuario_responsable' in payload));
    assert.equal(payload.ot_id, SOLICITUD.ot_id);
    assert.deepEqual(responsable, { id_empleado: 23, nombre: 'Maximo Sazo' });
  });

  it('reintentar y registrar evento: el responsable es el usuario de la sesión', async () => {
    const { llamadas, servicio } = servicioEspia();
    const ctrl = new LogisticaController(servicio, {} as any);
    await ctrl.reintentarStockGuia({ usuario: usuarioSesion, params: { id: 'GD-1' }, body: { usuario_responsable: 'Otra persona' } } as any, resFalso());
    await ctrl.registrarEventoTracking(
      { usuario: usuarioSesion, params: { id_guia: 'GD-1' }, body: { estado: 'Despachado', observacion: 'ok', usuario_responsable: 'Otra persona' } } as any,
      resFalso()
    );
    assert.deepEqual(llamadas.reintentar, ['GD-1', { id_empleado: 23, nombre: 'Maximo Sazo' }]);
    assert.deepEqual(llamadas.evento, ['GD-1', 'Despachado', { id_empleado: 23, nombre: 'Maximo Sazo' }, 'ok']);
  });
});

// ---------------------------------------------------------------------------
describe('GET /pedidos-pendientes: solo OT sin guía (un pedido, una guía)', () => {
  const ots = [
    { id: 'OT-A', estado: 'CERRADO', guias: [] },
    { id: 'OT-B', estado: 'CERRADO', guias: [{ id: 'GD-1', estado_actual: 'Preparado' }] },
    { id: 'OT-C', estado: 'PENDIENTE' },
    { id: 'OT-HIST-0001', estado: 'CERRADO', guias: [{ id: 'GD-HIST-0001', estado_actual: 'Entregado conforme' }] },
    { id: 'OT-D', estado: 'PARCIAL', guias: [{ id: 'GD-2', estado_actual: 'Error de stock' }] },
  ];
  const servicioCon = (lista: any[]) =>
    new LogisticaService({ getPedidosPendientes: async () => lista } as any, new InventarioEspia());

  it('excluye las OT que ya tienen guía, en cualquier estado (incluidas las históricas)', async () => {
    const ids = (await servicioCon(ots).getPedidosPendientes()).map((o: any) => o.id);
    assert.deepEqual(ids, ['OT-A', 'OT-C']);
  });

  it('una OT sin la propiedad guias se considera sin guía', async () => {
    const res = await servicioCon([{ id: 'OT-X', estado: 'CERRADO' }]).getPedidosPendientes();
    assert.deepEqual(res.map((o: any) => o.id), ['OT-X']);
  });

  it('mantiene el orden y los datos que entrega el repositorio', async () => {
    const res = await servicioCon(ots).getPedidosPendientes();
    assert.equal(res[0], ots[0], 'el mismo objeto, sin copiar ni recortar campos');
  });
});
