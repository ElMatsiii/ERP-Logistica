import { Prisma } from '@prisma/client';

/*
 * log_evento_tracking.id_empleado_responsable (db/ddl/005).
 *
 * Mientras el 005 no se aplique en la BD, la columna no existe: Logística sigue funcionando y solo
 * guarda el nombre (usuario_responsable). Cuando la columna aparece, se empieza a llenar sin reiniciar.
 * La columna NO está en el modelo Prisma todavía: si lo estuviera antes de existir, todas las lecturas
 * de eventos fallarían. Se agrega al modelo en un commit posterior, una vez aplicado el 005.
 */

/** ¿Existe la columna? Consulta de solo lectura a information_schema. */
export const SQL_EXISTE_COLUMNA_RESPONSABLE = Prisma.sql`
  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'logistica'
      AND table_name = 'log_evento_tracking'
      AND column_name = 'id_empleado_responsable'
  ) AS existe`;

/** Cada cuánto se vuelve a preguntar si la columna existe, mientras no exista. */
export const REINTENTO_DETECCION_MS = 60_000;

/**
 * Recuerda si la columna existe: un "sí" se recuerda siempre (una columna no desaparece);
 * un "no" (o un error al consultar) se vuelve a comprobar pasado `reintentoMs`.
 */
export function crearDetectorColumna(
  consultar: () => Promise<boolean>,
  opciones: { reintentoMs?: number; ahora?: () => number } = {}
) {
  const reintentoMs = opciones.reintentoMs ?? REINTENTO_DETECCION_MS;
  const ahora = opciones.ahora ?? Date.now;
  let existe = false;
  let proximaConsulta = 0;
  let enCurso: Promise<boolean> | null = null;

  return {
    async disponible(): Promise<boolean> {
      if (existe) return true;
      if (ahora() < proximaConsulta) return false;
      if (!enCurso) {
        enCurso = consultar()
          .then((r) => r === true)
          .catch((err) => {
            console.warn('[WARN] No se pudo comprobar la columna id_empleado_responsable:', (err as Error)?.message);
            return false;
          })
          .then((r) => {
            existe = r;
            proximaConsulta = ahora() + reintentoMs;
            enCurso = null;
            return r;
          });
      }
      return enCurso;
    },
  };
}

/** UPDATE parametrizado que asigna el responsable a un evento recién creado. */
export function sqlAsignarResponsable(idEvento: number, idEmpleado: number): Prisma.Sql {
  return Prisma.sql`
    UPDATE logistica.log_evento_tracking
    SET id_empleado_responsable = ${idEmpleado}
    WHERE id = ${idEvento}`;
}

/**
 * Dentro de la misma transacción que creó el evento: guarda el id del responsable si la columna existe.
 * Si falla (p. ej. FK hacia rrhh.empleado), falla la transacción completa, como cualquier otra escritura.
 */
export async function asignarResponsable(
  tx: { $executeRaw(query: Prisma.Sql): PromiseLike<number> },
  columnaDisponible: boolean,
  idEvento: number,
  idEmpleado: number
): Promise<boolean> {
  if (!columnaDisponible) return false;
  await tx.$executeRaw(sqlAsignarResponsable(idEvento, idEmpleado));
  return true;
}
