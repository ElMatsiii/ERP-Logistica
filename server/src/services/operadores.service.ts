import { obtenerClienteRrhh, rolLogisticaDesde, RrhhError, type ClienteRrhh, type EmpleadoRrhh } from '../integrations/rrhh/index.js';
import type { RolLogistica } from '../types/auth.types.js';
import { ValidationError } from './errores.js';

/**
 * Roles de RRHH que habilitan a operar una OT de picking: solo los del módulo.
 * El rol global "Administrador" entra a Logística como coordinador (roles.ts, sin cambios), pero NO opera OT.
 * Estos nombres deben existir en MAPA_ROLES_RRHH de roles.ts (lo verifica operadores.test.ts).
 */
export const ROLES_RRHH_OPERADOR_OT: readonly string[] = ['LOG_DESPACHO', 'LOG_COORDINADOR'];

export const MENSAJES_OPERADOR = {
  ID_INVALIDO: 'Debe indicar el operador de la OT (id de empleado de RRHH).',
  NO_EXISTE: (id: number) => `El operador ${id} no existe en RRHH.`,
  INACTIVO: (id: number) => `El operador ${id} no está activo en RRHH.`,
  SIN_ROL: (id: number) => `El empleado ${id} no tiene rol LOG_DESPACHO ni LOG_COORDINADOR en RRHH: no puede operar una OT.`,
  AUSENTE: 'El operador tiene una ausencia registrada en RRHH',
  RRHH_NO_DISPONIBLE: 'No se pudo consultar RRHH para validar al operador. Intente más tarde.',
} as const;

/** Operador validado: listo para guardar en log_ot_picking (id_operador, nombre_operador). */
export interface OperadorValidado {
  id_empleado: number;
  /** nombre + ' ' + apellido, tomado de RRHH */
  nombre_operador: string;
}

export interface OperadorRrhh {
  id_empleado: number;
  nombre: string;
  cargo: string | null;
  rol: RolLogistica;
  ausente_hoy: boolean;
}

const nombreCompleto = (e: Pick<EmpleadoRrhh, 'nombre' | 'apellido'>) => `${e.nombre ?? ''} ${e.apellido ?? ''}`.trim();

const normalizar = (nombre: string) => nombre.trim().toLowerCase();
const PERMITIDOS = new Set(ROLES_RRHH_OPERADOR_OT.map(normalizar));

/**
 * Rol de Logística con que el empleado opera OT, considerando solo LOG_DESPACHO y LOG_COORDINADOR
 * (con ambos, coordinador). null si no tiene ninguno, aunque tenga "Administrador".
 */
function rolDeOperador(e: Pick<EmpleadoRrhh, 'roles'>): RolLogistica | null {
  const rolesOperativos = (e.roles ?? []).filter((r) => typeof r === 'string' && PERMITIDOS.has(normalizar(r)));
  return rolLogisticaDesde(rolesOperativos);
}

/**
 * Operadores de OT según RRHH (solo LOG_DESPACHO y LOG_COORDINADOR).
 * Toda lectura pasa por el adaptador integrations/rrhh (respeta RRHH_MODO).
 *
 * validarOperador es la regla única para asignar o crear una OT (ELT-36 / ELT-37): úsela antes de
 * escribir log_ot_picking.id_operador, así el usuario recibe un 422 claro en vez de un error de FK.
 */
export class OperadoresService {
  constructor(private readonly clienteRrhh?: ClienteRrhh) {}

  private get rrhh(): ClienteRrhh {
    return this.clienteRrhh ?? obtenerClienteRrhh();
  }

  /**
   * Valida que el empleado pueda operar una OT en `fecha` (hoy por defecto):
   * existe y está activo, tiene rol de despacho o coordinación, y no tiene una ausencia aprobada o en curso.
   * Lanza ValidationError 400 (id mal formado), 422 (regla de negocio) o 503 (RRHH no disponible).
   */
  async validarOperador(idEmpleado: unknown, fecha: Date = new Date()): Promise<OperadorValidado> {
    const id = typeof idEmpleado === 'string' && /^\d+$/.test(idEmpleado.trim()) ? Number(idEmpleado) : idEmpleado;
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
      throw new ValidationError(MENSAJES_OPERADOR.ID_INVALIDO, 400);
    }

    const empleado = await this.leer(() => this.rrhh.obtenerEmpleado(id));
    if (!empleado) throw new ValidationError(MENSAJES_OPERADOR.NO_EXISTE(id), 422);
    if (empleado.estado !== 'activo') throw new ValidationError(MENSAJES_OPERADOR.INACTIVO(id), 422);
    if (!rolDeOperador(empleado)) throw new ValidationError(MENSAJES_OPERADOR.SIN_ROL(id), 422);
    if (await this.leer(() => this.rrhh.estaAusente(id, fecha))) {
      throw new ValidationError(MENSAJES_OPERADOR.AUSENTE, 422);
    }

    return { id_empleado: empleado.id_empleado, nombre_operador: nombreCompleto(empleado) };
  }

  /**
   * Empleados activos con rol de despacho o coordinación, ordenados por nombre.
   * Con `disponibles`, sin los que tienen una ausencia en `fecha`. Las ausencias se leen en una sola consulta.
   */
  async listarOperadores(opciones: { disponibles?: boolean; fecha?: Date } = {}): Promise<OperadorRrhh[]> {
    const fecha = opciones.fecha ?? new Date();
    const activos = await this.leer(() => this.rrhh.listarEmpleados({ soloActivos: true }));

    const conRol = activos
      .map((e) => ({ empleado: e, rol: rolDeOperador(e) }))
      .filter((x): x is { empleado: EmpleadoRrhh; rol: RolLogistica } => x.rol !== null);

    const ausentes = await this.leer(() => this.rrhh.ausentesEn(conRol.map((x) => x.empleado.id_empleado), fecha));

    return conRol
      .map(({ empleado, rol }) => ({
        id_empleado: empleado.id_empleado,
        nombre: nombreCompleto(empleado),
        cargo: empleado.cargo,
        rol,
        ausente_hoy: ausentes.has(empleado.id_empleado),
      }))
      .filter((o) => !opciones.disponibles || !o.ausente_hoy)
      .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es') || a.id_empleado - b.id_empleado);
  }

  /** Si RRHH no responde, 503: no es un problema del operador elegido. */
  private async leer<T>(leer: () => Promise<T>): Promise<T> {
    try {
      return await leer();
    } catch (err) {
      if (err instanceof RrhhError) throw new ValidationError(MENSAJES_OPERADOR.RRHH_NO_DISPONIBLE, 503);
      throw err;
    }
  }
}
