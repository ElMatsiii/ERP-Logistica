import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/*
 * log_evento_tracking.id_empleado_responsable: columna de db/ddl/005 (aplicada en Neon) y campo del
 * modelo Prisma. El repositorio la llena en cada evento nuevo con el id del usuario de la sesión.
 * Estas pruebas leen archivos del repositorio; no tocan la base de datos.
 */

/** npm test se ejecuta desde la raíz del repo; también funciona si se corre desde server/ */
function leerDelRepo(relativo: string): string {
  const candidatos = [relativo, `../${relativo}`].map((p) => path.resolve(process.cwd(), p));
  const archivo = candidatos.find((p) => fs.existsSync(p));
  assert.ok(archivo, `no se encontró ${relativo} en ${candidatos.join(' ni ')}`);
  return fs.readFileSync(archivo, 'utf8');
}

const sinComentariosSql = (sql: string) => sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');

describe('db/ddl/005 · columna aditiva y nullable, con la misma FK que 004', () => {
  const sql = leerDelRepo('db/ddl/005_responsable_evento_tracking.sql');
  const sinComentarios = sinComentariosSql(sql);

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

describe('prisma/schema.prisma · id_empleado_responsable en log_evento_tracking', () => {
  const schema = leerDelRepo('prisma/schema.prisma');
  const modelo = /model log_evento_tracking \{([\s\S]*?)\n\}/.exec(schema)?.[1] ?? '';

  it('el modelo tiene el campo opcional (Int?), igual que la columna nullable del 005', () => {
    assert.match(modelo, /^\s*id_empleado_responsable\s+Int\?\s*$/m);
  });

  it('se conservan las columnas que leen otros módulos', () => {
    for (const campo of ['guia_id', 'estado', 'fecha_hora', 'usuario_responsable', 'observacion']) {
      assert.match(modelo, new RegExp(`^\\s*${campo}\\s`, 'm'), campo);
    }
  });

  it('sin relación Prisma hacia rrhh y sin el esquema rrhh en schemas (regla de la sección 5)', () => {
    assert.doesNotMatch(modelo, /@relation[^\n]*id_empleado_responsable/);
    assert.match(schema, /schemas\s*=\s*\["logistica"\]/);
    assert.doesNotMatch(schema, /@@schema\("rrhh"\)/);
  });
});
