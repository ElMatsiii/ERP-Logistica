import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { LogisticaRepository } from './logistica.repository.js';
import { ClienteRrhhSimulado, EMPLEADOS_SIMULADOS as E } from '../integrations/rrhh/cliente-simulado.js';
import { RrhhError, type ClienteRrhh } from '../integrations/rrhh/index.js';

/*
 * El repositorio ya no consulta rrhh.empleado: delega en el adaptador (que respeta RRHH_MODO)
 * y conserva el respaldo (empleado real #23) solo cuando la BD no responde.
 * Ninguna de estas pruebas toca la base de datos.
 */

const RESPALDO = [{ id_empleado: 23, nombre: 'Maximo Sazo', cargo: 'Sin cargo vigente' }];

/** Cliente de RRHH cuyas lecturas fallan con el error indicado */
function clienteQueFalla(error: unknown): ClienteRrhh {
  const lanzar = async () => {
    throw error;
  };
  return Object.assign(new ClienteRrhhSimulado({ empleados: [], ausencias: [] }), {
    listarEmpleadosSeleccionables: lanzar,
    estaActivo: lanzar,
    nombresEmpleados: lanzar,
  });
}

const errorConexion = () =>
  new RrhhError({
    tipo: 'SIN_CONEXION',
    mensaje: 'No se pudo conectar con la BD para leer RRHH',
    operacion: 'x',
    cause: new Prisma.PrismaClientInitializationError("Can't reach database server", '6.0.0'),
  });

describe('Repositorio · empleados de RRHH a través del adaptador', () => {
  it('getEmpleados devuelve lo que entrega el adaptador', async () => {
    const cliente = new ClienteRrhhSimulado();
    const repo = new LogisticaRepository(cliente);
    assert.deepEqual(await repo.getEmpleados(), await cliente.listarEmpleadosSeleccionables());
  });

  it('existeEmpleado usa estaActivo del adaptador', async () => {
    const repo = new LogisticaRepository(new ClienteRrhhSimulado());
    assert.equal(await repo.existeEmpleado(E.RECEPCION), true);
    assert.equal(await repo.existeEmpleado(E.INACTIVO), false);
    assert.equal(await repo.existeEmpleado(999999), false);
  });

  it('nombres para el historial de recepciones vienen del adaptador', async () => {
    const repo = new LogisticaRepository(new ClienteRrhhSimulado()) as any;
    const { empleados, proveedores } = await repo.getNombresMaestros([E.RECEPCION, E.RECEPCION], []);
    assert.deepEqual([...empleados], [[E.RECEPCION, 'Nicolás Rojas']]);
    assert.equal(proveedores.size, 0);
  });

  describe('BD sin conexión: respaldo con el empleado #23', () => {
    it('getEmpleados devuelve el empleado de respaldo #23', async () => {
      assert.deepEqual(await new LogisticaRepository(clienteQueFalla(errorConexion())).getEmpleados(), RESPALDO);
    });

    it('existeEmpleado acepta solo al empleado de respaldo', async () => {
      const repo = new LogisticaRepository(clienteQueFalla(errorConexion()));
      assert.equal(await repo.existeEmpleado(23), true);
      assert.equal(await repo.existeEmpleado(E.RECEPCION), false); // #24 no está en el respaldo
    });

    it('también reconoce el error de conexión de Prisma sin envolver', async () => {
      const repo = new LogisticaRepository(clienteQueFalla({ code: 'P1001', message: 'sin red' }));
      assert.deepEqual(await repo.getEmpleados(), RESPALDO);
    });

    it('los nombres del historial quedan vacíos (el historial se muestra igual)', async () => {
      const repo = new LogisticaRepository(clienteQueFalla(errorConexion())) as any;
      const { empleados } = await repo.getNombresMaestros([E.RECEPCION], []);
      assert.equal(empleados.size, 0);
    });
  });

  it('un error que no es de conexión se propaga (no se disfraza con el respaldo)', async () => {
    const otro = new RrhhError({ tipo: 'SIN_PERMISO', mensaje: 'Sin permiso de lectura sobre el esquema rrhh', operacion: 'x', cause: { code: 'P2010' } });
    const repo = new LogisticaRepository(clienteQueFalla(otro));
    await assert.rejects(repo.getEmpleados(), RrhhError);
    await assert.rejects(repo.existeEmpleado(23), RrhhError);
  });
});
