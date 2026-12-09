import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import {
  asignarResponsable,
  crearDetectorColumna,
  REINTENTO_DETECCION_MS,
  sqlAsignarResponsable,
  SQL_EXISTE_COLUMNA_RESPONSABLE,
} from './responsable-evento.js';

const sqlDe = (q: Prisma.Sql) => q.sql.replace(/\s+/g, ' ').trim();

/** Reloj manual para probar los reintentos sin esperar */
function reloj(inicio = 1_000_000) {
  let t = inicio;
  return { ahora: () => t, avanzar: (ms: number) => { t += ms; } };
}

describe('id_empleado_responsable · detección de la columna (db/ddl/005)', () => {
  it('la consulta es de solo lectura sobre information_schema', () => {
    const sql = sqlDe(SQL_EXISTE_COLUMNA_RESPONSABLE);
    assert.match(sql, /^SELECT EXISTS \( SELECT 1 FROM information_schema\.columns/);
    assert.match(sql, /table_schema = 'logistica' AND table_name = 'log_evento_tracking' AND column_name = 'id_empleado_responsable'/);
  });

  it('si la columna existe, lo recuerda y no vuelve a consultar', async () => {
    let consultas = 0;
    const d = crearDetectorColumna(async () => { consultas++; return true; });
    assert.equal(await d.disponible(), true);
    assert.equal(await d.disponible(), true);
    assert.equal(consultas, 1);
  });

  it('si no existe, vuelve a consultar recién pasado el plazo (60 s por defecto)', async () => {
    assert.equal(REINTENTO_DETECCION_MS, 60_000);
    const r = reloj();
    let existe = false;
    let consultas = 0;
    const d = crearDetectorColumna(async () => { consultas++; return existe; }, { ahora: r.ahora });

    assert.equal(await d.disponible(), false);
    r.avanzar(30_000);
    assert.equal(await d.disponible(), false);
    assert.equal(consultas, 1, 'dentro del plazo no consulta');

    existe = true; // alguien aplicó el 005
    r.avanzar(30_001);
    assert.equal(await d.disponible(), true, 'sin reiniciar el servidor');
    assert.equal(consultas, 2);
  });

  it('un error al consultar cuenta como "no existe" (no bloquea la escritura del evento) y se reintenta', async () => {
    const r = reloj();
    let fallar = true;
    const d = crearDetectorColumna(async () => { if (fallar) throw new Error('sin red'); return true; }, { ahora: r.ahora, reintentoMs: 10 });
    assert.equal(await d.disponible(), false);
    fallar = false;
    r.avanzar(11);
    assert.equal(await d.disponible(), true);
  });

  it('llamadas simultáneas comparten una sola consulta', async () => {
    let consultas = 0;
    const d = crearDetectorColumna(async () => { consultas++; await new Promise((ok) => setTimeout(ok, 5)); return true; });
    const resultados = await Promise.all([d.disponible(), d.disponible(), d.disponible()]);
    assert.deepEqual(resultados, [true, true, true]);
    assert.equal(consultas, 1);
  });
});

describe('id_empleado_responsable · escritura dentro de la transacción', () => {
  function txEspia() {
    const ejecutadas: Prisma.Sql[] = [];
    return { ejecutadas, tx: { async $executeRaw(q: Prisma.Sql) { ejecutadas.push(q); return 1; } } };
  }

  it('con la columna: UPDATE parametrizado del evento recién creado', async () => {
    const { ejecutadas, tx } = txEspia();
    assert.equal(await asignarResponsable(tx, true, 501, 23), true);
    assert.equal(ejecutadas.length, 1);
    assert.equal(sqlDe(ejecutadas[0]), 'UPDATE logistica.log_evento_tracking SET id_empleado_responsable = ? WHERE id = ?');
    assert.deepEqual(ejecutadas[0].values, [23, 501]);
  });

  it('sin la columna: no ejecuta nada (el evento se guarda solo con el nombre)', async () => {
    const { ejecutadas, tx } = txEspia();
    assert.equal(await asignarResponsable(tx, false, 501, 23), false);
    assert.equal(ejecutadas.length, 0);
  });

  it('si el UPDATE falla (p. ej. FK hacia rrhh.empleado), el error llega a la transacción', async () => {
    const tx = { async $executeRaw() { throw new Error('violates foreign key constraint'); } };
    await assert.rejects(asignarResponsable(tx, true, 501, 90004), /foreign key/);
  });

  it('el valor nunca va dentro del texto SQL', () => {
    const q = sqlAsignarResponsable(7, 24);
    assert.doesNotMatch(q.sql, /\b(7|24)\b/);
  });
});

describe('db/ddl/005 · columna aditiva y nullable, con la misma FK que 004', () => {
  // npm test se ejecuta desde la raíz del repo; también funciona si se corre desde server/
  const candidatos = ['db/ddl/005_responsable_evento_tracking.sql', '../db/ddl/005_responsable_evento_tracking.sql'].map((p) =>
    path.resolve(process.cwd(), p)
  );
  const archivo = candidatos.find((p) => fs.existsSync(p));
  assert.ok(archivo, `no se encontró el 005 en ${candidatos.join(' ni ')}`);
  const sql = fs.readFileSync(archivo, 'utf8');
  const sinComentarios = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

  it('agrega la columna nullable de forma idempotente y no borra ni renombra nada', () => {
    assert.match(sinComentarios, /ADD COLUMN IF NOT EXISTS id_empleado_responsable INTEGER NULL/);
    assert.doesNotMatch(sinComentarios, /DROP COLUMN|RENAME|DROP TABLE|ALTER COLUMN/i);
  });

  it('FK hacia rrhh.empleado con ON DELETE RESTRICT NOT VALID, protegida con to_regclass', () => {
    assert.match(sinComentarios, /FOREIGN KEY \(id_empleado_responsable\) REFERENCES rrhh\.empleado \(id_empleado\)\s+ON DELETE RESTRICT NOT VALID/);
    assert.match(sinComentarios, /to_regclass\('rrhh\.empleado'\) IS NULL/);
  });

  it('no escribe en rrhh y es apto para run-ddl.ts (sin punto y coma en comentarios)', () => {
    assert.doesNotMatch(sinComentarios, /(INSERT INTO|UPDATE|DELETE FROM|ALTER TABLE)\s+rrhh\./i);
    const comentarios = sql.split('\n').filter((l) => l.trim().startsWith('--'));
    assert.ok(comentarios.every((l) => !l.includes(';')));
  });
});
