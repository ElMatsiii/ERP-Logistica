/**
 * Tipos de la integración con RRHH (repo Pabluntt/Lesgo-RRHH).
 * Reflejan las tablas reales del esquema `rrhh` de la BD del curso, que Logística solo lee.
 */

export type ModoRrhh = 'bd' | 'simulado';

export type EstadoEmpleadoRrhh = 'activo' | 'inactivo';
export type EstadoUsuarioRrhh = 'activo' | 'inactivo' | 'bloqueado';

/**
 * Cuenta de acceso: rrhh.usuario + rrhh.empleado + roles (rrhh.empleado_rol / rrhh.rol).
 * Se usa solo para autenticar dentro del servidor.
 */
export interface CuentaRrhh {
  id_empleado: number;
  rut: string;
  nombre: string;
  apellido: string;
  email: string;
  estado_empleado: EstadoEmpleadoRrhh;
  estado_usuario: EstadoUsuarioRrhh;
  /** Hash bcrypt de RRHH. Nunca sale del servidor: no se devuelve en respuestas ni se registra en logs. */
  password_hash: string;
  /** Nombres de rrhh.rol, ordenados por id_rol */
  roles: string[];
  /** Cargo vigente (contrato activo → contrato_cargo → cargo), si existe */
  cargo: string | null;
}

/** Datos públicos de un empleado (sin credenciales). */
export interface EmpleadoRrhh {
  id_empleado: number;
  rut: string;
  nombre: string;
  apellido: string;
  email: string | null;
  estado: string;
  /** Nombres de rrhh.rol, ordenados por id_rol */
  roles: string[];
  /** Cargo vigente (contrato activo → contrato_cargo → cargo), si existe */
  cargo: string | null;
}

/** Empleado activo para elegir en un selector (p. ej. receptor en muelle). */
export interface EmpleadoSeleccionable {
  id_empleado: number;
  /** nombre + ' ' + apellido */
  nombre: string;
  /** Cargo vigente, o 'Sin cargo vigente' */
  cargo: string;
}

export interface FiltroEmpleadosRrhh {
  /** Nombre de rol en RRHH (p. ej. 'LOG_DESPACHO'); sin distinguir mayúsculas */
  rol?: string;
  soloActivos?: boolean;
}

export interface EstadoConexionRrhh {
  modo: ModoRrhh;
  ok: boolean;
  error?: string;
}

export interface ClienteRrhh {
  readonly modo: ModoRrhh;
  verificarConexion(): Promise<EstadoConexionRrhh>;
  buscarCuentaPorEmail(email: string): Promise<CuentaRrhh | null>;
  buscarCuentaPorId(idEmpleado: number): Promise<CuentaRrhh | null>;
  obtenerEmpleado(idEmpleado: number): Promise<EmpleadoRrhh | null>;
  listarEmpleados(filtro?: FiltroEmpleadosRrhh): Promise<EmpleadoRrhh[]>;
  /** true si el empleado tiene una ausencia aprobada o en curso que cubre `fecha` */
  estaAusente(idEmpleado: number, fecha: Date): Promise<boolean>;
  /** De los ids dados, los que están ausentes en `fecha` (mismo criterio que estaAusente), en una sola consulta. */
  ausentesEn(idsEmpleado: readonly number[], fecha: Date): Promise<Set<number>>;
  /**
   * Empleados activos para un selector: primero los de Logística (rol LOG_* o cargo de Logística),
   * después el resto, por id. Es la consulta que usaba getEmpleados del repositorio (PR #11).
   */
  listarEmpleadosSeleccionables(): Promise<EmpleadoSeleccionable[]>;
  /** true si el empleado existe y está activo (antes existeEmpleado del repositorio). */
  estaActivo(idEmpleado: number): Promise<boolean>;
  /** Nombre (nombre + apellido) de cada id que exista, activo o no. Ids sin empleado no aparecen. */
  nombresEmpleados(ids: readonly number[]): Promise<Map<number, string>>;
}
