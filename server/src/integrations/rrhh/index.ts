import { prisma } from '../../lib/prisma.js';
import { ClienteRrhhBd, type EjecutorSql } from './cliente-bd.js';
import { ClienteRrhhSimulado } from './cliente-simulado.js';
import type { ClienteRrhh } from './tipos.js';

export * from './tipos.js';
export { RrhhError } from './errores.js';
export type { TipoErrorRrhh } from './errores.js';
export { ClienteRrhhBd } from './cliente-bd.js';
export type { EjecutorSql } from './cliente-bd.js';
export { ClienteRrhhSimulado, EMPLEADOS_SIMULADOS } from './cliente-simulado.js';
export { rolLogisticaDesde, traducirRolRrhh, rolesRrhhPara } from './roles.js';
export { verificarRrhhConLimite, LIMITE_HEALTH_RRHH_MS } from './salud.js';

/**
 * Elige el cliente según RRHH_MODO (sin fallback silencioso a datos simulados):
 * - bd (o vacío, valor por defecto) -> lee el esquema rrhh real de la BD del curso (solo SELECT).
 * - simulado (explícito, solo tests) -> datos en memoria, no toca la BD.
 */
export function crearClienteRrhh(env: NodeJS.ProcessEnv = process.env, db: EjecutorSql = prisma): ClienteRrhh {
  const modo = env.RRHH_MODO?.trim().toLowerCase() ?? '';

  if (modo === '' || modo === 'bd') {
    console.log('[RRHH] Modo BD: se lee el esquema rrhh de la BD del curso (solo lectura).');
    return new ClienteRrhhBd(db);
  }

  if (modo === 'simulado') {
    console.log('[RRHH] Modo SIMULADO explícito: empleados de prueba en memoria (solo tests).');
    return new ClienteRrhhSimulado();
  }

  throw new Error(`RRHH_MODO="${env.RRHH_MODO}" no es válido. Use "bd" (o "simulado" solo en pruebas).`);
}

let instancia: ClienteRrhh | null = null;

/**
 * Cliente compartido por el servidor. Se crea en el primer uso (no al importar el módulo),
 * para que ya estén cargadas las variables del .env.
 */
export function obtenerClienteRrhh(): ClienteRrhh {
  if (!instancia) instancia = crearClienteRrhh();
  return instancia;
}

/** Solo para tests: permite inyectar un cliente o volver a leer el entorno. */
export function fijarClienteRrhh(cliente: ClienteRrhh | null): void {
  instancia = cliente;
}
