import type { ErrorRespuestaVentas } from './tipos.js';

export type TipoErrorVentas =
  | 'VALIDACION' // 400: INVALID_QUERY / INVALID_ORDER_ID
  | 'NO_AUTORIZADO' // 401/403: UNAUTHENTICATED (API key ausente o distinta)
  | 'NO_ENCONTRADO' // 404: ORDER_NOT_FOUND
  | 'NO_CONFIGURADO' // 503: INTEGRATION_NOT_CONFIGURED
  | 'NO_DISPONIBLE' // 503: ORDERS_UNAVAILABLE o 5xx
  | 'TIMEOUT' // Ventas no respondió dentro del tiempo límite
  | 'SIN_CONEXION' // Error de red / servicio caído
  | 'RESPUESTA_INVALIDA'; // Respuesta no JSON o contrato inesperado

export class VentasError extends Error {
  readonly tipo: TipoErrorVentas;
  readonly status: number | null;
  readonly codigo: string | null;
  readonly ruta: string;
  readonly reintentable: boolean;

  constructor(opciones: {
    tipo: TipoErrorVentas;
    mensaje: string;
    ruta: string;
    status?: number | null;
    codigo?: string | null;
  }) {
    super(opciones.mensaje);
    this.name = 'VentasError';
    this.tipo = opciones.tipo;
    this.status = opciones.status ?? null;
    this.codigo = opciones.codigo ?? null;
    this.ruta = opciones.ruta;
    this.reintentable = ['TIMEOUT', 'SIN_CONEXION', 'NO_DISPONIBLE'].includes(opciones.tipo);
  }
}

export function tipoPorRespuestaVentas(status: number, codigo?: string | null): TipoErrorVentas {
  if (codigo === 'INTEGRATION_NOT_CONFIGURED') return 'NO_CONFIGURADO';
  if (status === 400) return 'VALIDACION';
  if (status === 401 || status === 403) return 'NO_AUTORIZADO';
  if (status === 404) return 'NO_ENCONTRADO';
  return 'NO_DISPONIBLE';
}

export function errorDesdeRespuestaVentas(
  status: number,
  ruta: string,
  cuerpo: unknown
): VentasError {
  const formato = cuerpo as Partial<ErrorRespuestaVentas> | null;
  const codigo = typeof formato?.code === 'string' ? formato.code : null;
  const tipo = tipoPorRespuestaVentas(status, codigo);
  const detalle =
    (typeof formato?.error === 'string' && formato.error.trim()) ||
    (typeof formato?.message === 'string' && formato.message.trim()) ||
    `Ventas respondió HTTP ${status}`;

  const mensaje =
    tipo === 'NO_AUTORIZADO'
      ? `API key de Ventas rechazada: ${detalle}`
      : tipo === 'NO_CONFIGURADO'
      ? `Integración en Ventas no configurada: ${detalle}`
      : detalle;

  return new VentasError({ tipo, mensaje, ruta, status, codigo });
}
