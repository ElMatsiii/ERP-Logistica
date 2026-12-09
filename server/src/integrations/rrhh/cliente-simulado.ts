import { fechaCalendario, sumarDias } from './fechas.js';
import type {
  ClienteRrhh,
  CuentaRrhh,
  EmpleadoRrhh,
  EmpleadoSeleccionable,
  EstadoConexionRrhh,
  EstadoEmpleadoRrhh,
  EstadoUsuarioRrhh,
  FiltroEmpleadosRrhh,
} from './tipos.js';

/** Empleado de prueba: rrhh.empleado + rrhh.usuario (opcional) + roles + cargo vigente. */
export interface EmpleadoSimulado {
  id_empleado: number;
  rut: string;
  nombre: string;
  apellido: string;
  email: string | null;
  estado: EstadoEmpleadoRrhh;
  cargo: string | null;
  /** Nombres de rrhh.rol, en orden de id_rol */
  roles: string[];
  /** Sin usuario = el empleado existe pero no puede iniciar sesión */
  usuario?: { estado: EstadoUsuarioRrhh; password_hash: string };
}

/** Fila de rrhh.solicitud_ausencia (fechas YYYY-MM-DD, ambas inclusive). */
export interface AusenciaSimulada {
  id_empleado: number;
  estado: 'pendiente' | 'aprobada' | 'en_curso' | 'rechazada';
  fecha_inicio: string;
  fecha_fin: string;
}

/** Estados de solicitud_ausencia que cuentan como ausencia (igual que en el cliente de BD). */
export const ESTADOS_AUSENCIA_VIGENTE: readonly AusenciaSimulada['estado'][] = ['aprobada', 'en_curso'];

/**
 * CONTRASEÑA DE DEMO de todas las cuentas simuladas (RRHH_MODO=simulado): LesGo-Demo-2026
 *
 * Solo existe en estos datos en memoria; no es una contraseña de RRHH ni va en .env.
 * Todas las cuentas la comparten, así que los casos de cuenta bloqueada, empleado inactivo y sin rol
 * de Logística pasan la contraseña y fallan en la validación que corresponde.
 * Iniciar sesión con el email de la cuenta, p. ej. mpizarro@lesgo.test (ver empleadosSimuladosPorDefecto).
 */
export const CONTRASENA_DEMO = 'LesGo-Demo-2026';

/**
 * bcrypt (bcryptjs, costo 10) de CONTRASENA_DEMO, precalculado para no gastar ~100 ms
 * por cada cliente simulado que se crea.
 */
export const HASH_SIMULADO = '$2b$10$5ovnYQsASparZwg8AgtPw.Okn01693JZ9993CdSFf7H1CmMZx9Sq6';

/**
 * IDs de los empleados de prueba, para usarlos en tests sin repetir números.
 * COORDINADOR, DESPACHO y RECEPCION son empleados reales de rrhh.empleado (#22, #23 y #24), los mismos de
 * USUARIOS_LOGISTICA (auth.service.ts). El resto son casos ficticios en el rango 90001-90010, que no existe
 * en RRHH: solo sirven para tests unitarios (una escritura con ellos sería rechazada por las FK).
 * Los IDs de prueba anteriores a la integración (empleados y OC) ya no existen en los maestros reales: no usarlos.
 */
export const EMPLEADOS_SIMULADOS = {
  COORDINADOR: 22,
  DESPACHO: 23,
  RECEPCION: 24,
  ADMINISTRADOR_ERP: 90001,
  DESPACHO_AUSENTE: 90002,
  VARIOS_ROLES: 90003,
  BLOQUEADO: 90004,
  INACTIVO: 90005,
  SIN_ROL_LOGISTICA: 90006,
  SIN_USUARIO: 90007,
} as const;

const E = EMPLEADOS_SIMULADOS;
const activo = { estado: 'activo' as const, password_hash: HASH_SIMULADO };

export function empleadosSimuladosPorDefecto(): EmpleadoSimulado[] {
  return [
    {
      id_empleado: E.DESPACHO, rut: '15.432.908-2', nombre: 'Maximo', apellido: 'Sazo',
      email: 'msazo@lesgo.test', estado: 'activo', cargo: 'Encargado de Despacho e-Commerce',
      roles: ['LOG_DESPACHO'], usuario: { ...activo },
    },
    {
      id_empleado: E.DESPACHO_AUSENTE, rut: '16.204.551-8', nombre: 'Valentina', apellido: 'Rojas',
      email: 'vrojas@lesgo.test', estado: 'activo', cargo: 'Operadora de Picking',
      roles: ['LOG_DESPACHO'], usuario: { ...activo },
    },
    {
      id_empleado: E.VARIOS_ROLES, rut: '18.553.120-4', nombre: 'Javiera', apellido: 'Muñoz',
      email: 'jmunoz@lesgo.test', estado: 'activo', cargo: 'Operadora Logística Polivalente',
      roles: ['Asistente', 'LOG_DESPACHO', 'LOG_RECEPCION'], usuario: { ...activo },
    },
    {
      id_empleado: E.RECEPCION, rut: '14.981.452-3', nombre: 'Nicolás', apellido: 'Rojas',
      email: 'nrojas@lesgo.test', estado: 'activo', cargo: 'Encargado de Recepción en Muelle',
      roles: ['LOG_RECEPCION'], usuario: { ...activo },
    },
    {
      id_empleado: E.COORDINADOR, rut: '17.892.341-5', nombre: 'Maximiliano', apellido: 'Pizarro',
      email: 'mpizarro@lesgo.test', estado: 'activo', cargo: 'Coordinador General de Logística',
      roles: ['LOG_COORDINADOR'], usuario: { ...activo },
    },
    {
      id_empleado: E.ADMINISTRADOR_ERP, rut: '12.345.678-5', nombre: 'Andrea', apellido: 'Soto',
      email: 'asoto@lesgo.test', estado: 'activo', cargo: 'Administradora del ERP',
      roles: ['Administrador'], usuario: { ...activo },
    },
    {
      id_empleado: E.BLOQUEADO, rut: '19.876.543-1', nombre: 'Diego', apellido: 'Fuentes',
      email: 'dfuentes@lesgo.test', estado: 'activo', cargo: 'Operador de Picking',
      roles: ['LOG_DESPACHO'], usuario: { estado: 'bloqueado', password_hash: HASH_SIMULADO },
    },
    {
      id_empleado: E.INACTIVO, rut: '13.579.246-0', nombre: 'Patricio', apellido: 'Vera',
      email: 'pvera@lesgo.test', estado: 'inactivo', cargo: null,
      roles: ['LOG_RECEPCION'], usuario: { ...activo },
    },
    {
      id_empleado: E.SIN_ROL_LOGISTICA, rut: '16.789.012-3', nombre: 'Camila', apellido: 'Herrera',
      email: 'cherrera@lesgo.test', estado: 'activo', cargo: 'Ejecutiva Comercial',
      roles: ['CRM_EJECUTIVO'], usuario: { ...activo },
    },
    {
      id_empleado: E.SIN_USUARIO, rut: '20.111.222-6', nombre: 'Tomás', apellido: 'Lagos',
      email: null, estado: 'activo', cargo: 'Bodeguero',
      roles: ['LOG_DESPACHO'],
    },
  ];
}

/** Ausencias relativas a `hoy`, para que el caso "ausente hoy" no caduque. */
export function ausenciasSimuladasPorDefecto(hoy: Date): AusenciaSimulada[] {
  const f = (dias: number) => fechaCalendario(sumarDias(hoy, dias));
  return [
    // Vigente hoy
    { id_empleado: E.DESPACHO_AUSENTE, estado: 'aprobada', fecha_inicio: f(-1), fecha_fin: f(3) },
    // Ya terminó: no cuenta
    { id_empleado: E.DESPACHO, estado: 'aprobada', fecha_inicio: f(-20), fecha_fin: f(-10) },
    // Cubre hoy, pero no está aprobada: no cuenta
    { id_empleado: E.RECEPCION, estado: 'pendiente', fecha_inicio: f(0), fecha_fin: f(2) },
    { id_empleado: E.VARIOS_ROLES, estado: 'rechazada', fecha_inicio: f(-1), fecha_fin: f(1) },
  ];
}

export interface OpcionesClienteSimulado {
  empleados?: EmpleadoSimulado[];
  ausencias?: AusenciaSimulada[];
  /** Fecha de referencia para las ausencias por defecto (inyectable en tests) */
  hoy?: Date;
}

/**
 * Cliente de RRHH en memoria (RRHH_MODO=simulado). No toca la BD: sirve para desarrollo y tests
 * mientras RRHH crea los roles y las cuentas de Logística. Devuelve copias, para que quien llama
 * no pueda alterar los datos de prueba.
 */
export class ClienteRrhhSimulado implements ClienteRrhh {
  readonly modo = 'simulado' as const;
  private readonly empleados: EmpleadoSimulado[];
  private readonly ausencias: AusenciaSimulada[];

  constructor(opciones: OpcionesClienteSimulado = {}) {
    this.empleados = structuredClone(opciones.empleados ?? empleadosSimuladosPorDefecto());
    this.ausencias = structuredClone(opciones.ausencias ?? ausenciasSimuladasPorDefecto(opciones.hoy ?? new Date()));
  }

  async verificarConexion(): Promise<EstadoConexionRrhh> {
    return { modo: this.modo, ok: true };
  }

  async buscarCuentaPorEmail(email: string): Promise<CuentaRrhh | null> {
    const buscado = typeof email === 'string' ? email.trim().toLowerCase() : '';
    if (!buscado) return null;
    const empleado = this.empleados.find((e) => e.email?.toLowerCase() === buscado);
    return empleado ? aCuenta(empleado) : null;
  }

  async buscarCuentaPorId(idEmpleado: number): Promise<CuentaRrhh | null> {
    const empleado = this.empleados.find((e) => e.id_empleado === idEmpleado);
    return empleado ? aCuenta(empleado) : null;
  }

  async obtenerEmpleado(idEmpleado: number): Promise<EmpleadoRrhh | null> {
    const empleado = this.empleados.find((e) => e.id_empleado === idEmpleado);
    return empleado ? aEmpleado(empleado) : null;
  }

  async listarEmpleados(filtro: FiltroEmpleadosRrhh = {}): Promise<EmpleadoRrhh[]> {
    const rol = filtro.rol?.trim().toLowerCase();
    return this.empleados
      .filter((e) => !filtro.soloActivos || e.estado === 'activo')
      .filter((e) => !rol || e.roles.some((r) => r.toLowerCase() === rol))
      .sort((a, b) => a.id_empleado - b.id_empleado)
      .map(aEmpleado);
  }

  /** Misma regla que la consulta de BD: rol LOG_* o cargo que contenga "log?stica", y luego por id. */
  async listarEmpleadosSeleccionables(): Promise<EmpleadoSeleccionable[]> {
    const deLogistica = (e: EmpleadoSimulado) =>
      e.roles.some((r) => r.trim().toUpperCase().startsWith('LOG_')) || /log.stica/i.test(e.cargo ?? '');
    return this.empleados
      .filter((e) => e.estado === 'activo')
      .sort((a, b) => Number(deLogistica(b)) - Number(deLogistica(a)) || a.id_empleado - b.id_empleado)
      .map((e) => ({ id_empleado: e.id_empleado, nombre: nombreCompleto(e), cargo: e.cargo ?? 'Sin cargo vigente' }));
  }

  async estaActivo(idEmpleado: number): Promise<boolean> {
    return this.empleados.some((e) => e.id_empleado === idEmpleado && e.estado === 'activo');
  }

  async nombresEmpleados(ids: readonly number[]): Promise<Map<number, string>> {
    const buscados = new Set(ids);
    return new Map(this.empleados.filter((e) => buscados.has(e.id_empleado)).map((e) => [e.id_empleado, nombreCompleto(e)]));
  }

  async ausentesEn(idsEmpleado: readonly number[], fecha: Date): Promise<Set<number>> {
    const dia = fechaCalendario(fecha);
    return new Set([...new Set(idsEmpleado)].filter((id) => this.ausenteEnDia(id, dia)));
  }

  async estaAusente(idEmpleado: number, fecha: Date): Promise<boolean> {
    return this.ausenteEnDia(idEmpleado, fechaCalendario(fecha));
  }

  /** Ausencia aprobada o en curso que cubre el día (YYYY-MM-DD), ambos extremos incluidos. */
  private ausenteEnDia(idEmpleado: number, dia: string): boolean {
    return this.ausencias.some(
      (a) =>
        a.id_empleado === idEmpleado &&
        ESTADOS_AUSENCIA_VIGENTE.includes(a.estado) &&
        a.fecha_inicio <= dia &&
        dia <= a.fecha_fin
    );
  }
}

const nombreCompleto = (e: EmpleadoSimulado) => `${e.nombre} ${e.apellido ?? ''}`.trim();

/** Solo empleados con usuario y email tienen cuenta (el login de RRHH es por email). */
function aCuenta(e: EmpleadoSimulado): CuentaRrhh | null {
  if (!e.usuario || !e.email) return null;
  return {
    id_empleado: e.id_empleado,
    rut: e.rut,
    nombre: e.nombre,
    apellido: e.apellido,
    email: e.email,
    estado_empleado: e.estado,
    estado_usuario: e.usuario.estado,
    password_hash: e.usuario.password_hash,
    roles: [...e.roles],
    cargo: e.cargo,
  };
}

/** Datos públicos: nunca incluye password_hash ni el estado del usuario. */
function aEmpleado(e: EmpleadoSimulado): EmpleadoRrhh {
  return {
    id_empleado: e.id_empleado,
    rut: e.rut,
    nombre: e.nombre,
    apellido: e.apellido,
    email: e.email,
    estado: e.estado,
    roles: [...e.roles],
    cargo: e.cargo,
  };
}
