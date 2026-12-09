import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MENSAJES_OPERADOR, OperadoresService, ROLES_RRHH_OPERADOR_OT } from './operadores.service.js';
import { MAPA_ROLES_RRHH, rolLogisticaDesde } from '../integrations/rrhh/roles.js';
import { ValidationError } from './errores.js';
import { LogisticaController } from '../controllers/logistica.controller.js';
import { ClienteRrhhSimulado, EMPLEADOS_SIMULADOS as E } from '../integrations/rrhh/cliente-simulado.js';
import { RrhhError, type ClienteRrhh } from '../integrations/rrhh/index.js';
import { sumarDias } from '../integrations/rrhh/fechas.js';

// Fecha fija: la ausencia simulada de E.DESPACHO_AUSENTE cubre este día (desde HOY-1 hasta HOY+3)
const HOY = new Date(2026, 11, 9, 10, 0);
const servicio = (cliente: ClienteRrhh = new ClienteRrhhSimulado({ hoy: HOY })) => new OperadoresService(cliente);

async function rechazaCon(promesa: Promise<unknown>, status: number, mensaje: string) {
  await assert.rejects(promesa, (err: unknown) => {
    assert.ok(err instanceof ValidationError, `se esperaba ValidationError y llegó ${err}`);
    assert.equal(err.statusCode, status);
    assert.equal(err.message, mensaje);
    return true;
  });
}

/** Cliente de RRHH cuyas lecturas fallan como si la BD no respondiera */
const rrhhCaido = (): ClienteRrhh => {
  const falla = async () => {
    throw new RrhhError({ tipo: 'SIN_CONEXION', mensaje: 'No se pudo conectar con la BD para leer RRHH', operacion: 'x' });
  };
  return Object.assign(new ClienteRrhhSimulado(), { obtenerEmpleado: falla, estaAusente: falla, listarEmpleados: falla, ausentesEn: falla });
};

describe('Operadores · validarOperador (regla única para asignar o crear OT)', () => {
  it('válido: operador de despacho activo y sin ausencia → id y nombre tomados de RRHH', async () => {
    assert.deepEqual(await servicio().validarOperador(E.DESPACHO, HOY), { id_empleado: E.DESPACHO, nombre_operador: 'Maximo Sazo' });
  });

  it('también es válido el coordinador (LOG_COORDINADOR) y quien tiene varios roles con LOG_DESPACHO', async () => {
    const s = servicio();
    assert.equal((await s.validarOperador(E.COORDINADOR, HOY)).nombre_operador, 'Maximiliano Pizarro');
    assert.equal((await s.validarOperador(E.VARIOS_ROLES, HOY)).id_empleado, E.VARIOS_ROLES);
  });

  describe('rol global "Administrador": entra a Logística, pero no opera OT', () => {
    it('el Administrador sigue entrando a Logística como coordinador (roles.ts sin cambios)', async () => {
      const cuenta = await new ClienteRrhhSimulado().buscarCuentaPorId(E.ADMINISTRADOR_ERP);
      assert.deepEqual(cuenta?.roles, ['Administrador']);
      assert.equal(rolLogisticaDesde(cuenta?.roles), 'COORDINADOR_LOGISTICA');
    });

    it('solo con "Administrador" → 422: no puede ser operador de una OT', async () => {
      await rechazaCon(servicio().validarOperador(E.ADMINISTRADOR_ERP, HOY), 422, MENSAJES_OPERADOR.SIN_ROL(E.ADMINISTRADOR_ERP));
    });

    it('"Administrador" junto a LOG_DESPACHO → válido, como operador de despacho', async () => {
      const cliente = new ClienteRrhhSimulado({
        empleados: [{ id_empleado: 90008, rut: '9-9', nombre: 'Ana', apellido: 'Paz', email: null, estado: 'activo', cargo: null, roles: ['Administrador', 'LOG_DESPACHO'] }],
        ausencias: [],
      });
      const s = servicio(cliente);
      assert.equal((await s.validarOperador(90008, HOY)).nombre_operador, 'Ana Paz');
      assert.equal((await s.listarOperadores({ fecha: HOY }))[0]?.rol, 'OPERADOR_DESPACHO');
    });

    it('los nombres de rol que habilitan a operar existen en roles.ts (si RRHH los renombra, este test avisa)', () => {
      assert.deepEqual([...ROLES_RRHH_OPERADOR_OT].sort(), ['LOG_COORDINADOR', 'LOG_DESPACHO']);
      assert.equal(MAPA_ROLES_RRHH.LOG_DESPACHO, 'OPERADOR_DESPACHO');
      assert.equal(MAPA_ROLES_RRHH.LOG_COORDINADOR, 'COORDINADOR_LOGISTICA');
    });
  });

  it('el id puede llegar como texto numérico (p. ej. desde el body)', async () => {
    assert.equal((await servicio().validarOperador(String(E.DESPACHO), HOY)).id_empleado, E.DESPACHO);
  });

  it('inexistente → 422', async () => {
    await rechazaCon(servicio().validarOperador(999999, HOY), 422, MENSAJES_OPERADOR.NO_EXISTE(999999));
  });

  it('inactivo → 422 (antes que revisar el rol)', async () => {
    await rechazaCon(servicio().validarOperador(E.INACTIVO, HOY), 422, MENSAJES_OPERADOR.INACTIVO(E.INACTIVO));
  });

  it('sin rol de despacho ni de coordinación → 422 (recepción o roles de otros módulos)', async () => {
    await rechazaCon(servicio().validarOperador(E.RECEPCION, HOY), 422, MENSAJES_OPERADOR.SIN_ROL(E.RECEPCION));
    await rechazaCon(servicio().validarOperador(E.SIN_ROL_LOGISTICA, HOY), 422, MENSAJES_OPERADOR.SIN_ROL(E.SIN_ROL_LOGISTICA));
  });

  it('con una ausencia aprobada o en curso hoy → 422 "El operador tiene una ausencia registrada en RRHH"', async () => {
    await rechazaCon(servicio().validarOperador(E.DESPACHO_AUSENTE, HOY), 422, 'El operador tiene una ausencia registrada en RRHH');
  });

  it('la ausencia se evalúa en la fecha indicada (fuera de la ausencia es válido)', async () => {
    const otroDia = sumarDias(HOY, 10);
    assert.equal((await servicio().validarOperador(E.DESPACHO_AUSENTE, otroDia)).id_empleado, E.DESPACHO_AUSENTE);
  });

  it('una cuenta bloqueada no impide operar: se valida al empleado, no su acceso al sistema', async () => {
    assert.equal((await servicio().validarOperador(E.BLOQUEADO, HOY)).id_empleado, E.BLOQUEADO);
  });

  it('id ausente o mal formado → 400', async () => {
    for (const id of [undefined, null, 0, -1, 1.5, 'abc', '', '23a', {}]) {
      await rechazaCon(servicio().validarOperador(id, HOY), 400, MENSAJES_OPERADOR.ID_INVALIDO);
    }
  });

  it('RRHH no disponible → 503 (no culpa al operador)', async () => {
    await rechazaCon(servicio(rrhhCaido()).validarOperador(E.DESPACHO, HOY), 503, MENSAJES_OPERADOR.RRHH_NO_DISPONIBLE);
  });
});

describe('Operadores · listarOperadores', () => {
  it('lista los empleados activos con rol de despacho o coordinación, marcando quién está ausente hoy', async () => {
    const lista = await servicio().listarOperadores({ fecha: HOY });
    const ids: number[] = lista.map((o) => o.id_empleado).sort((a, b) => a - b);
    // (antes del deepEqual: assert.deepEqual estrecha el tipo de `ids`)
    assert.ok(!ids.includes(E.RECEPCION), 'recepción no opera OT');
    assert.ok(!ids.includes(E.INACTIVO) && !ids.includes(E.SIN_ROL_LOGISTICA));
    assert.ok(!ids.includes(E.ADMINISTRADOR_ERP), 'el Administrador global no es operador de OT');
    assert.deepEqual(ids, [E.COORDINADOR, E.DESPACHO, E.DESPACHO_AUSENTE, E.VARIOS_ROLES, E.BLOQUEADO, E.SIN_USUARIO].sort((a, b) => a - b));

    const sazo = lista.find((o) => o.id_empleado === E.DESPACHO);
    assert.deepEqual(sazo, { id_empleado: E.DESPACHO, nombre: 'Maximo Sazo', cargo: 'Encargado de Despacho e-Commerce', rol: 'OPERADOR_DESPACHO', ausente_hoy: false });
    assert.equal(lista.find((o) => o.id_empleado === E.DESPACHO_AUSENTE)?.ausente_hoy, true);
    assert.equal(lista.find((o) => o.id_empleado === E.COORDINADOR)?.rol, 'COORDINADOR_LOGISTICA');
  });

  it('ordena por nombre', async () => {
    const nombres = (await servicio().listarOperadores({ fecha: HOY })).map((o) => o.nombre);
    assert.deepEqual(nombres, [...nombres].sort((a, b) => a.localeCompare(b, 'es')));
  });

  it('disponibles: excluye a los ausentes en la fecha', async () => {
    const ids = (await servicio().listarOperadores({ disponibles: true, fecha: HOY })).map((o) => o.id_empleado);
    assert.ok(!ids.includes(E.DESPACHO_AUSENTE));
    assert.ok(ids.includes(E.DESPACHO) && ids.includes(E.COORDINADOR));
  });

  it('cada operador disponible pasa validarOperador (las dos reglas coinciden)', async () => {
    const s = servicio();
    for (const o of await s.listarOperadores({ disponibles: true, fecha: HOY })) {
      assert.equal((await s.validarOperador(o.id_empleado, HOY)).id_empleado, o.id_empleado);
    }
  });

  it('consulta las ausencias una sola vez para todos (no una por operador)', async () => {
    const cliente = new ClienteRrhhSimulado({ hoy: HOY });
    let llamadas = 0;
    const original = cliente.ausentesEn.bind(cliente);
    cliente.ausentesEn = async (ids, fecha) => { llamadas++; return original(ids, fecha); };
    cliente.estaAusente = async () => assert.fail('no debe consultar ausencias de a una');
    await new OperadoresService(cliente).listarOperadores({ fecha: HOY });
    assert.equal(llamadas, 1);
  });

  it('RRHH no disponible → 503', async () => {
    await rechazaCon(servicio(rrhhCaido()).listarOperadores({ fecha: HOY }), 503, MENSAJES_OPERADOR.RRHH_NO_DISPONIBLE);
  });
});

describe('Operadores · GET /api/logistica/operadores (controlador)', () => {
  const resFalso = () => {
    const r: any = { statusCode: 200, body: null };
    r.status = (c: number) => { r.statusCode = c; return r; };
    r.json = (b: any) => { r.body = b; return r; };
    return r;
  };
  // El servicio de logística no se usa en esta ruta: se pasa un objeto vacío para no crear el real
  const controlador = (operadores: OperadoresService) => new LogisticaController({} as any, operadores);

  it('?disponibles=true excluye a los ausentes; sin el parámetro los incluye', async () => {
    const operadores = new OperadoresService(new ClienteRrhhSimulado());
    const c = controlador(operadores);
    const todos = resFalso();
    await c.getOperadores({ query: {} } as any, todos);
    const disponibles = resFalso();
    await c.getOperadores({ query: { disponibles: 'true' } } as any, disponibles);
    assert.equal(todos.statusCode, 200);
    assert.ok(todos.body.some((o: any) => o.id_empleado === E.DESPACHO_AUSENTE));
    assert.ok(!disponibles.body.some((o: any) => o.id_empleado === E.DESPACHO_AUSENTE));
  });

  it('RRHH no disponible → 503 con el mensaje', async () => {
    const res = resFalso();
    await controlador(new OperadoresService(rrhhCaido())).getOperadores({ query: { disponibles: 'true' } } as any, res);
    assert.equal(res.statusCode, 503);
    assert.deepEqual(res.body, { error: MENSAJES_OPERADOR.RRHH_NO_DISPONIBLE });
  });
});

describe('Receptores en muelle · listarReceptores (opción B: solo LOG_RECEPCION o LOG_COORDINADOR)', () => {
  it('lista solo empleados activos con LOG_RECEPCION o LOG_COORDINADOR, por nombre', async () => {
    const lista = await servicio().listarReceptores();
    const ids: number[] = lista.map((r) => r.id_empleado).sort((a, b) => a - b);
    // (antes del deepEqual: assert.deepEqual estrecha el tipo de `ids`)
    assert.ok(!ids.includes(E.DESPACHO), 'despacho no recibe en muelle');
    assert.ok(!ids.includes(E.INACTIVO), 'inactivo no aparece aunque tenga LOG_RECEPCION');
    assert.ok(!ids.includes(E.ADMINISTRADOR_ERP), 'el Administrador global no cuenta');
    assert.ok(!ids.includes(E.SIN_ROL_LOGISTICA));
    assert.deepEqual(ids, [E.COORDINADOR, E.RECEPCION, E.VARIOS_ROLES].sort((a, b) => a - b));
    const nombres = lista.map((r) => r.nombre);
    assert.deepEqual(nombres, [...nombres].sort((a, b) => a.localeCompare(b, 'es')));
  });

  it('misma forma que GET /empleados (cargo siempre con texto) y con el rol con que recibe', async () => {
    const lista = await servicio().listarReceptores();
    assert.deepEqual(lista.find((r) => r.id_empleado === E.RECEPCION), {
      id_empleado: E.RECEPCION, nombre: 'Nicolas Rojas', cargo: 'Encargado de Recepción en Muelle', rol: 'OPERADOR_RECEPCION',
    });
    assert.equal(lista.find((r) => r.id_empleado === E.COORDINADOR)?.rol, 'COORDINADOR_LOGISTICA');
    // Javiera tiene LOG_DESPACHO y LOG_RECEPCION: para recibir cuenta solo LOG_RECEPCION
    assert.equal(lista.find((r) => r.id_empleado === E.VARIOS_ROLES)?.rol, 'OPERADOR_RECEPCION');
  });

  it('sin cargo vigente en RRHH → "Sin cargo vigente"', async () => {
    const cliente = new ClienteRrhhSimulado({
      empleados: [{ id_empleado: 90009, rut: '9-9', nombre: 'Ana', apellido: 'Paz', email: null, estado: 'activo', cargo: null, roles: ['LOG_RECEPCION'] }],
      ausencias: [],
    });
    assert.deepEqual(await servicio(cliente).listarReceptores(), [
      { id_empleado: 90009, nombre: 'Ana Paz', cargo: 'Sin cargo vigente', rol: 'OPERADOR_RECEPCION' },
    ]);
  });

  it('RRHH no disponible → 503', async () => {
    await rechazaCon(servicio(rrhhCaido()).listarReceptores(), 503, MENSAJES_OPERADOR.RRHH_NO_DISPONIBLE);
  });

  it('GET /receptores (controlador): responde la lista y 503 si RRHH no responde', async () => {
    const res = (): any => {
      const r: any = { statusCode: 200, body: null };
      r.status = (c: number) => { r.statusCode = c; return r; };
      r.json = (b: any) => { r.body = b; return r; };
      return r;
    };
    const ok = res();
    await new LogisticaController({} as any, servicio()).getReceptores({} as any, ok);
    assert.equal(ok.statusCode, 200);
    assert.ok(ok.body.some((r: any) => r.id_empleado === E.RECEPCION));

    const caido = res();
    await new LogisticaController({} as any, servicio(rrhhCaido())).getReceptores({} as any, caido);
    assert.equal(caido.statusCode, 503);
  });
});
