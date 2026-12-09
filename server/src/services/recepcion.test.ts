import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { LogisticaService, ValidationError, type RegistrarRecepcionRequest } from './logistica.service.js';
import {
  ClienteInventarioSimulado,
  InventarioError,
  type RecepcionInventarioInput,
} from '../integrations/inventario/index.js';
import { MENSAJES_OPERADOR, OperadoresService } from './operadores.service.js';
import { ClienteRrhhSimulado, EMPLEADOS_SIMULADOS as E } from '../integrations/rrhh/cliente-simulado.js';
import { RrhhError } from '../integrations/rrhh/index.js';
import { Prisma } from '@prisma/client';

/** Error que lanza Prisma cuando no llega a la base (lo reconoce esErrorDeConexion) */
const errorSinBase = () => new Prisma.PrismaClientInitializationError("Can't reach database server", 'test');

// ---------------------------------------------------------------------------
// Repositorio falso en memoria con lo que usa la recepción en muelle
// ---------------------------------------------------------------------------
function crearRepositorio() {
  const actas: any[] = [];
  /** pendiente = pedida − Σ(recibida − dañada) de todas las recepciones de la OC, mínimo 0 */
  const pendiente = (idOc: number, d: { id_producto: number; cantidad_esperada: number }) => {
    const aptas = actas
      .filter((a) => a.id_oc === idOc)
      .flatMap((a) => a.detalles)
      .filter((det: any) => det.id_producto === d.id_producto)
      .reduce((suma: number, det: any) => suma + det.cantidad_recibida - det.cantidad_danada, 0);
    return Math.max(d.cantidad_esperada - aptas, 0);
  };
  const repo = {
    actas,
    fallarGuardado: null as Error | null,
    /** Base caída para las lecturas de OC: con respaldo responde la OC de ejemplo, sin respaldo falla */
    baseCaida: false,
    // OC como las devuelve la vista compras.v_oc_recepcion: solo EMITIDA o CON_PROBLEMAS.
    // Una OC COMPLETADA o CANCELADA existe en Compras pero no aparece aquí (getCompraById → null).
    ocs: new Map<number, any>([
      // Pendiente fijo: alcanza para las solicitudes de prueba aunque se repitan
      [1, {
        id_oc: 1, folio: 'OC-2026-00001', id_proveedor: 4, proveedor: 'LEGO System A/S', estado: 'EMITIDA',
        detalles: [{ id_producto: 75192, cantidad_pendiente: 10 }, { id_producto: 75288, cantidad_pendiente: 5 }],
      }],
      // Sin cantidad_pendiente: se calcula con las actas guardadas, como v_oc_recepcion_detalle
      [3, {
        id_oc: 3, folio: 'OC-2026-00003', id_proveedor: 4, proveedor: 'LEGO System A/S', estado: 'EMITIDA',
        detalles: [{ id_producto: 75192, cantidad_esperada: 4 }],
      }],
    ]),
    async getCompraById(id: number, { respaldoEnMemoria = true }: { respaldoEnMemoria?: boolean } = {}) {
      if (repo.baseCaida && !respaldoEnMemoria) throw errorSinBase();
      const oc = repo.ocs.get(id);
      if (!oc) return null;
      return { ...oc, detalles: oc.detalles.map((d: any) => ({ ...d, cantidad_pendiente: d.cantidad_pendiente ?? pendiente(id, d) })) };
    },
    async existeRecepcion(idOc: number, guia: string) {
      return actas.some((a) => a.id_oc === idOc && a.nro_guia_proveedor === guia);
    },
    async registrarRecepcionTransaccional(data: any) {
      if (repo.fallarGuardado) {
        const err = repo.fallarGuardado;
        repo.fallarGuardado = null;
        throw err;
      }
      const acta = { id: actas.length + 1, ...data };
      actas.push(acta);
      return acta;
    },
  };
  return repo;
}

/** Cliente simulado que registra lo enviado y puede fallar a pedido */
class InventarioEspia extends ClienteInventarioSimulado {
  enviados: RecepcionInventarioInput[] = [];
  fallar: InventarioError | null = null;

  async registrarRecepcion(input: RecepcionInventarioInput) {
    this.enviados.push(structuredClone(input));
    if (this.fallar) throw this.fallar;
    return super.registrarRecepcion(input);
  }
}

const SOLICITUD = (): RegistrarRecepcionRequest => ({
  id_oc: 1,
  id_empleado_receptor: 24,
  nro_guia_proveedor: 'gp-oc1-1',
  lineas: [
    { id_producto: 75192, id_bodega: 1, cantidad_esperada: 10, cantidad_recibida: 10, cantidad_danada: 1, motivo_dano: 'Caja aplastada' },
    { id_producto: 75288, id_bodega: 2, cantidad_esperada: 5, cantidad_recibida: 3, cantidad_danada: 0 },
  ],
});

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
describe('Recepción en muelle con Inventario (Fase 4)', () => {
  let inventario: InventarioEspia;
  let repo: ReturnType<typeof crearRepositorio>;
  // El receptor se valida contra RRHH (cliente simulado: #24 recepción, #22 coordinador, #23 despacho)
  const servicio = (operadores = new OperadoresService(new ClienteRrhhSimulado())) =>
    new LogisticaService(repo as any, inventario, operadores);

  beforeEach(() => {
    inventario = new InventarioEspia();
    repo = crearRepositorio();
  });

  it('Inventario registra el ingreso de las aptas por bodega y luego se guarda el acta', async () => {
    const res = await servicio().registrarRecepcion(SOLICITUD());

    assert.equal(res.inventario.registrado, true);
    assert.ok(res.inventario.id_movimiento_ingreso);

    const enviado = inventario.enviados[0];
    assert.equal(enviado.id_oc, 1);
    assert.equal(enviado.id_proveedor, 4, 'el proveedor se toma de la OC');
    assert.equal(enviado.nro_guia_proveedor, 'GP-OC1-1', 'la guía se normaliza en mayúsculas');
    assert.equal(enviado.id_empleado, 24);
    assert.deepEqual(enviado.lineas, [
      { id_producto: 75192, id_bodega: 1, cantidad: 9 },
      { id_producto: 75288, id_bodega: 2, cantidad: 3 },
    ]);

    const acta = repo.actas[0];
    assert.equal(acta.id_proveedor, 4);
    assert.equal(acta.nro_guia_proveedor, 'GP-OC1-1');
    assert.deepEqual(acta.detalles.map((d: any) => d.id_bodega), [1, 2]);
    assert.match(acta.observacion, /movimiento #/);
  });

  it('rechaza un producto repetido en la recepción, sin llamar a Inventario ni guardar el acta', async () => {
    const solicitud = SOLICITUD();
    solicitud.lineas = [
      { id_producto: 75192, id_bodega: 1, cantidad_esperada: 4, cantidad_recibida: 4, cantidad_danada: 0 },
      { id_producto: 75192, id_bodega: 1, cantidad_esperada: 3, cantidad_recibida: 2, cantidad_danada: 0 },
    ];
    await esperarError(servicio().registrarRecepcion(solicitud), 422, /El producto 75192 viene más de una vez/);
    assert.equal(inventario.enviados.length, 0);
    assert.equal(repo.actas.length, 0);
  });

  describe('cantidades contra lo pendiente de la OC (L3)', () => {
    /** Una entrega de la OC 3 (pide 4 del 75192) */
    const entregaOc3 = (guia: string, recibida: number, danada = 0): RegistrarRecepcionRequest => ({
      id_oc: 3,
      id_empleado_receptor: 24,
      nro_guia_proveedor: guia,
      lineas: [{ id_producto: 75192, id_bodega: 1, cantidad_esperada: 4, cantidad_recibida: recibida, cantidad_danada: danada }],
    });

    it('una segunda entrega que supera lo pendiente → 422, sin llamar a Inventario ni guardar el acta', async () => {
      await servicio().registrarRecepcion(entregaOc3('gp-1', 2));
      await esperarError(
        servicio().registrarRecepcion(entregaOc3('gp-2', 4)),
        422,
        /^Del producto 75192 faltan 2 unidades; no se pueden recibir 4\.$/
      );
      assert.equal(inventario.enviados.length, 1);
      assert.equal(repo.actas.length, 1);
    });

    it('ignora la cantidad_esperada que manda el cliente', async () => {
      const solicitud = SOLICITUD();
      solicitud.lineas[0].cantidad_esperada = 999; // pendiente 10: recibe 10
      solicitud.lineas[1].cantidad_esperada = 1; // pendiente 5: recibir 3 es válido
      const res = await servicio().registrarRecepcion(solicitud);
      assert.equal(res.resumen.total_esperado, 15);
      assert.equal(res.resumen.estado_recepcion, 'PARCIAL');
      assert.deepEqual(repo.actas[0].detalles.map((d: any) => d.cantidad_esperada), [10, 5]);

      // Una esperada inflada no permite recibir más de lo pendiente
      const inflada = SOLICITUD();
      inflada.nro_guia_proveedor = 'gp-inflada';
      inflada.lineas[1] = { ...inflada.lineas[1], cantidad_esperada: 50, cantidad_recibida: 6 };
      await esperarError(servicio().registrarRecepcion(inflada), 422, /^Del producto 75288 faltan 5 unidades; no se pueden recibir 6\.$/);
    });

    it('el acta guarda lo pendiente al recibir, no el total de la OC', async () => {
      await servicio().registrarRecepcion(entregaOc3('gp-1', 3));
      await servicio().registrarRecepcion(entregaOc3('gp-2', 1));
      assert.deepEqual(repo.actas.map((a) => a.detalles[0].cantidad_esperada), [4, 1]);
      assert.deepEqual(repo.actas.map((a) => a.estado), ['PARCIAL', 'CONFORME']);
    });

    it('§4.3: pide 4, llegan 4 con 1 dañada (pendiente 1) y luego llega 1 sana', async () => {
      const primera = await servicio().registrarRecepcion(entregaOc3('gp-1', 4, 1));
      assert.equal(primera.resumen.estado_recepcion, 'CON_OBSERVACIONES');
      assert.deepEqual(inventario.enviados[0].lineas, [{ id_producto: 75192, id_bodega: 1, cantidad: 3 }]);
      assert.equal((await repo.getCompraById(3)).detalles[0].cantidad_pendiente, 1);

      // Recibir 2 superaría lo pendiente
      await esperarError(servicio().registrarRecepcion(entregaOc3('gp-2', 2)), 422, /faltan 1 unidades; no se pueden recibir 2/);

      const segunda = await servicio().registrarRecepcion(entregaOc3('gp-2', 1));
      assert.equal(segunda.resumen.estado_recepcion, 'CONFORME');
      assert.equal(repo.actas[1].detalles[0].cantidad_esperada, 1);
      assert.deepEqual(inventario.enviados[1].lineas, [{ id_producto: 75192, id_bodega: 1, cantidad: 1 }]);
      assert.equal((await repo.getCompraById(3)).detalles[0].cantidad_pendiente, 0);

      // Con todo recibido, otra unidad se rechaza
      await esperarError(
        servicio().registrarRecepcion(entregaOc3('gp-3', 1)),
        422,
        /^Del producto 75192 ya se recibió todo lo pedido en la OC\.$/
      );
    });
  });

  it('no envía líneas sin aptas; si todo llegó dañado, guarda el acta sin llamar a Inventario', async () => {
    const solicitud = SOLICITUD();
    solicitud.lineas = [
      { id_producto: 75192, id_bodega: null, cantidad_esperada: 2, cantidad_recibida: 2, cantidad_danada: 2, motivo_dano: 'Humedad' },
    ];
    const res = await servicio().registrarRecepcion(solicitud);
    assert.equal(res.inventario.registrado, false);
    assert.match(String(res.inventario.motivo), /No hay unidades aptas/);
    assert.equal(inventario.enviados.length, 0);
    assert.equal(repo.actas.length, 1);
  });

  it('exige receptor, guía del proveedor y bodega en líneas con aptas (#16 y #17)', async () => {
    const sinReceptor = { ...SOLICITUD(), id_empleado_receptor: undefined };
    await esperarError(servicio().registrarRecepcion(sinReceptor), 400, /receptor/);

    const sinGuia = { ...SOLICITUD(), nro_guia_proveedor: '  ' };
    await esperarError(servicio().registrarRecepcion(sinGuia), 400, /guía/);

    const sinBodega = SOLICITUD();
    sinBodega.lineas[1].id_bodega = null;
    await esperarError(servicio().registrarRecepcion(sinBodega), 400, /bodega/);

    assert.equal(inventario.enviados.length, 0);
    assert.equal(repo.actas.length, 0);
  });

  it('rechaza un receptor que no existe en RRHH', async () => {
    await esperarError(servicio().registrarRecepcion({ ...SOLICITUD(), id_empleado_receptor: 999 }), 422, /no existe/);
    assert.equal(inventario.enviados.length, 0);
  });

  describe('receptor: misma regla que el selector (LOG_RECEPCION o LOG_COORDINADOR)', () => {
    const conReceptor = (id: number) => ({ ...SOLICITUD(), id_empleado_receptor: id });

    it('acepta a recepción (#24), al coordinador (#22) y a quien tiene LOG_RECEPCION entre varios roles', async () => {
      for (const id of [E.RECEPCION, E.COORDINADOR, E.VARIOS_ROLES]) {
        repo = crearRepositorio();
        inventario = new InventarioEspia();
        const res = await servicio().registrarRecepcion({ ...conReceptor(id), nro_guia_proveedor: `gp-${id}` });
        assert.equal(inventario.enviados[0].id_empleado, id, `receptor ${id}`);
        assert.ok(res.recepcion);
      }
    });

    it('despacho sin LOG_RECEPCION → 422 con mensaje claro, sin llamar a Inventario ni guardar el acta', async () => {
      await esperarError(servicio().registrarRecepcion(conReceptor(E.DESPACHO)), 422, /no tiene rol LOG_RECEPCION ni LOG_COORDINADOR/);
      assert.equal(inventario.enviados.length, 0);
      assert.equal(repo.actas.length, 0);
    });

    it('el Administrador global no puede ser receptor → 422 con el mensaje exacto', async () => {
      await assert.rejects(servicio().registrarRecepcion(conReceptor(E.ADMINISTRADOR_ERP)), (err: unknown) => {
        assert.ok(err instanceof ValidationError);
        assert.equal(err.statusCode, 422);
        assert.equal(err.message, MENSAJES_OPERADOR.RECEPTOR_SIN_ROL(E.ADMINISTRADOR_ERP));
        return true;
      });
    });

    it('sin rol de Logística → 422; inactivo → 422 "no existe o no está activo"', async () => {
      await esperarError(servicio().registrarRecepcion(conReceptor(E.SIN_ROL_LOGISTICA)), 422, /no tiene rol/);
      await esperarError(servicio().registrarRecepcion(conReceptor(E.INACTIVO)), 422, /no existe o no está activo/);
      assert.equal(inventario.enviados.length, 0);
    });

    it('RRHH no disponible → 503, sin llamar a Inventario', async () => {
      const caido = Object.assign(new ClienteRrhhSimulado(), {
        obtenerEmpleado: async () => {
          throw new RrhhError({ tipo: 'SIN_CONEXION', mensaje: 'x', operacion: 'obtenerEmpleado' });
        },
      });
      await esperarError(servicio(new OperadoresService(caido)).registrarRecepcion(SOLICITUD()), 503);
      assert.equal(inventario.enviados.length, 0);
    });
  });

  it('rechaza una OC que no existe en Compras', async () => {
    await esperarError(
      servicio().registrarRecepcion({ ...SOLICITUD(), id_oc: 9999 }),
      404,
      /^La OC #9999 no existe o no admite recepciones\.$/
    );
    assert.equal(inventario.enviados.length, 0);
  });

  it('rechaza con 404 una OC que no está en la vista de Compras (COMPLETADA, CANCELADA, BORRADOR)', async () => {
    // La OC 2 existe en Compras pero está COMPLETADA: la vista no la muestra y no se llama a Inventario
    const solicitud = { ...SOLICITUD(), id_oc: 2 };
    solicitud.lineas = [solicitud.lineas[0]];
    await esperarError(
      servicio().registrarRecepcion(solicitud),
      404,
      /^La OC #2 no existe o no admite recepciones\.$/
    );
    assert.equal(inventario.enviados.length, 0);
    assert.equal(repo.actas.length, 0);
  });

  it('GET de una OC fuera de la vista responde 404 con el mismo mensaje', async () => {
    await esperarError(servicio().getCompraById(2), 404, /^La OC #2 no existe o no admite recepciones\.$/);
  });

  it('rechaza un producto que no pertenece a la OC', async () => {
    const solicitud = SOLICITUD();
    solicitud.lineas[1].id_producto = 12345;
    await esperarError(servicio().registrarRecepcion(solicitud), 409, /12345 no pertenece/);
    assert.equal(inventario.enviados.length, 0);
  });

  it('la misma guía del proveedor no se registra dos veces para la OC', async () => {
    await servicio().registrarRecepcion(SOLICITUD());
    await esperarError(servicio().registrarRecepcion(SOLICITUD()), 409, /ya se registró/);
    assert.equal(inventario.enviados.length, 1, 'no se vuelve a llamar a Inventario');
  });

  it('Inventario caído: 503 y no se guarda el acta', async () => {
    inventario.fallar = new InventarioError({ tipo: 'SIN_CONEXION', mensaje: 'No se pudo conectar', ruta: '/movimientos/recepcion' });
    await esperarError(servicio().registrarRecepcion(SOLICITUD()), 503, /Intente más tarde/);
    assert.equal(repo.actas.length, 0);
  });

  it('Inventario no reconoce una bodega: 422 con su mensaje', async () => {
    const solicitud = SOLICITUD();
    solicitud.lineas[0].id_bodega = 99;
    await esperarError(servicio().registrarRecepcion(solicitud), 422, /bodega con ID 99/);
    assert.equal(repo.actas.length, 0);
  });

  it('si falla el guardado después del ingreso, reintentar la misma recepción no duplica el ingreso', async () => {
    repo.fallarGuardado = new Error('conexión perdida a mitad de la transacción');
    await esperarError(servicio().registrarRecepcion(SOLICITUD()), 500, /Vuelva a confirmar/);
    assert.equal(repo.actas.length, 0);

    const res = await servicio().registrarRecepcion(SOLICITUD());
    assert.equal(repo.actas.length, 1);
    assert.equal(inventario.enviados.length, 2);
    // Inventario devuelve el mismo movimiento: no hubo doble ingreso
    const primero = await inventario.registrarRecepcion({ ...inventario.enviados[0] });
    assert.equal(res.inventario.id_movimiento_ingreso, primero.ingreso.id_movimiento);
  });

  it('base caída al guardar el acta: 503 "vuelva a confirmar", sin acta en memoria, y el reintento no duplica el ingreso', async () => {
    repo.fallarGuardado = errorSinBase();
    await esperarError(servicio().registrarRecepcion(SOLICITUD()), 503, /Vuelva a confirmar la misma recepción/);
    assert.equal(inventario.enviados.length, 1, 'Inventario se llamó una vez');
    assert.equal(repo.actas.length, 0, 'no queda un acta que Compras no vería');

    const res = await servicio().registrarRecepcion(SOLICITUD());
    assert.equal(repo.actas.length, 1);
    assert.equal(inventario.enviados.length, 2);
    assert.equal(inventario.enviados[1].nro_guia_proveedor, inventario.enviados[0].nro_guia_proveedor, 'misma guía');
    // Inventario devuelve el mismo movimiento: no hubo doble ingreso
    const primero = await inventario.registrarRecepcion({ ...inventario.enviados[0] });
    assert.equal(res.inventario.id_movimiento_ingreso, primero.ingreso.id_movimiento);
  });

  it('base caída al leer la OC: 503 sin usar la OC de ejemplo y sin llamar a Inventario', async () => {
    repo.baseCaida = true;
    await esperarError(servicio().registrarRecepcion(SOLICITUD()), 503, /base de datos no responde/);
    assert.equal(inventario.enviados.length, 0);
    assert.equal(repo.actas.length, 0);
  });
});
