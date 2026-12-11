export type EstadoOT = 'PENDIENTE' | 'EN_PROCESO' | 'PARCIAL' | 'CERRADO';

export type EstadoGuia =
  | 'Pendiente de stock'
  | 'Error de stock'
  | 'Preparado'
  | 'Despachado'
  | 'En tránsito'
  | 'Entregado conforme'
  | 'Entrega Fallida'
  | string;

export interface Region {
  id: number;
  nombre: string;
}

export interface Comuna {
  id: number;
  region_id: number;
  nombre: string;
  region?: Region;
}

export interface Direccion {
  id: number;
  cliente_id: number;
  cliente_nombre?: string;
  cliente_rut?: string;
  comuna_id: number;
  calle: string;
  numero: string;
  depto?: string | null;
  referencia?: string | null;
  activa: boolean;
  comuna?: Comuna;
}

export interface DetalleOT {
  id: number;
  ot_id: string;
  id_producto: number;
  sku: string;
  nombre_producto: string;
  cant_solicitada: number;
  cant_recolectada: number;
  peso_unitario_kg?: number | null;
  largo_cm?: number | null;
  alto_cm?: number | null;
  ancho_cm?: number | null;
}

export interface OTPicking {
  id: string;
  id_pedido: number;
  id_operador: number;
  nombre_operador: string;
  estado: EstadoOT;
  fecha_creacion: string;
  cliente_id?: number | null;
  cliente_nombre?: string | null;
  cliente_rut?: string | null;
  direccion_id?: number | null;
  direccion?: Direccion;
  detalles?: DetalleOT[];
  guias?: Array<{
    id: string;
    num_seguimiento: string;
    estado_actual: string;
    fecha_emision: string;
  }>;
  empaque_sugerido?: {
    largo_cm: number;
    alto_cm: number;
    ancho_cm: number;
    peso_real_kg: number;
  };
  /** Si Inventario entregó peso y medidas de todos los productos (si no, el empaque es estimado) */
  fichas_inventario?: {
    completas: boolean;
    faltantes: number[];
    error?: string;
  };
}

export interface CoberturaServicio {
  id: number;
  servicio_id: number;
  comuna_id: number;
  vigente: boolean;
  vigencia_desde?: string;
  vigencia_hasta?: string;
}

export interface TarifaServicio {
  id: number;
  servicio_id: number;
  comuna_id: number;
  peso_desde_kg: number;
  peso_hasta_kg: number;
  precio_base: number;
  precio_kg_adicional: number;
  vigencia_desde?: string;
  vigencia_hasta?: string;
}

export interface Servicio {
  id: number;
  transportista_id: number;
  nombre: string;
  dias_transito_comprometidos: number;
  activo: boolean;
  coberturas?: CoberturaServicio[];
  tarifas?: TarifaServicio[];
}

export interface Transportista {
  id: number;
  rut: string;
  nombre: string;
  contacto_email: string;
  contacto_telefono: string;
  factor_volumetrico_default: number;
  activo: boolean;
  servicios: Servicio[];
}

export interface BultoInput {
  largo_cm: number;
  alto_cm: number;
  ancho_cm: number;
  peso_real_kg: number;
}

export interface Bulto extends BultoInput {
  id?: number;
  guia_id?: string;
  peso_volumetrico_kg: number;
}

export interface EventoTracking {
  id: number;
  guia_id: string;
  estado: string;
  fecha_hora: string;
  usuario_responsable: string;
  /** rrhh.empleado de quien registró el evento; nulo en eventos anteriores a la Fase 4 */
  id_empleado_responsable?: number | null;
  observacion: string;
}

export interface IncidenciaGuia {
  id: number;
  guia_id: string;
  tipo: string;
  descripcion: string;
  evento_tracking_id: number | null;
  id_caso_postventa: number | null;
  fecha_registro?: string;
}

export interface GuiaDespacho {
  id: string;
  ot_id: string;
  transportista_id: number;
  servicio_id: number;
  direccion_id: number;
  num_seguimiento: string;
  factor_volumetrico_aplicado: number;
  peso_real_total_kg: number | string;
  peso_volumetrico_total_kg: number | string;
  costo_envio: number | string;
  estado_actual: string;
  fecha_emision: string;
  ot?: OTPicking;
  transportista?: Transportista;
  servicio?: Servicio;
  direccion?: Direccion;
  bultos?: Bulto[];
  eventos?: EventoTracking[];
  incidencias?: IncidenciaGuia[];
}

/** Respuesta de Inventario al egreso de stock de una guía */
export interface ConfirmacionStock {
  ok: boolean;
  id_movimiento_egreso?: number;
  id_movimiento_liberacion?: number | null;
  error?: string;
  tipo_error?: string;
  reintentable?: boolean;
}

/** Guías que esperan que Inventario confirme el egreso (las asigna el sistema) */
export const ESTADOS_STOCK = ['Pendiente de stock', 'Error de stock'];

export interface CotizacionResponse {
  cubicacion: {
    bultos: Array<BultoInput & { peso_volumetrico_kg: number; peso_a_cobrar_kg: number }>;
    peso_real_total_kg: number;
    peso_volumetrico_total_kg: number;
    peso_cobrado_total_kg: number;
    factor_volumetrico_aplicado: number;
  };
  tiene_cobertura: boolean;
  costo_estimado: number;
  comuna_destino?: string;
  transportista_nombre?: string;
}

/**
 * Línea de una OC, desde compras.v_oc_recepcion_detalle (una por producto). El saldo suma todas
 * las recepciones de la OC: apta = recibida − dañada; pendiente = max(esperada − apta, 0).
 */
export interface DetalleOrdenCompra {
  id: number;
  id_oc: number;
  id_producto: number;
  /** Desde el maestro de Inventario; null si Inventario no tiene el producto */
  sku?: string | null;
  nombre_producto?: string;
  /** Unidades pedidas en la OC */
  cantidad_esperada: number;
  /** Σ recibidas en todas las recepciones de la OC */
  cantidad_recibida: number;
  /** Σ dañadas en todas las recepciones de la OC */
  cantidad_danada: number;
  /** recibida − dañada: lo que ya entró a Inventario */
  cantidad_apta: number;
  /** Lo que falta recibir: tope de la próxima recepción */
  cantidad_pendiente: number;
  peso_unitario_kg?: number | null;
}

/** OC que admite recepción (EMITIDA o CON_PROBLEMAS), desde compras.v_oc_recepcion */
export interface OrdenCompra {
  id_oc: number;
  /** OC-AAAA-NNNNN: el número que trae la guía del proveedor */
  folio: string;
  id_proveedor?: number;
  proveedor: string;
  /** RUT del proveedor (76123456-0) */
  rut_nit: string | null;
  estado: string;
  fecha_emision?: string;
  /** Día comprometido por el proveedor (YYYY-MM-DD, sin hora); null si la OC no lo indica */
  fecha_entrega_esperada: string | null;
  /** Día (hora de Chile, YYYY-MM-DD) de la última recepción; null si todavía no hay ninguna */
  fecha_ultima_recepcion: string | null;
  detalles: DetalleOrdenCompra[];
}

export interface LineaRecepcionInput {
  id_producto: number;
  cantidad_esperada: number;
  cantidad_recibida: number;
  cantidad_danada: number;
  motivo_dano?: string | null;
}

export interface LineaRecepcionPayload extends LineaRecepcionInput {
  /** Bodega de Inventario donde entran las unidades aptas */
  id_bodega: number | null;
}

export interface RegistrarRecepcionPayload {
  id_oc: number;
  id_empleado_receptor: number;
  nro_guia_proveedor: string;
  observacion?: string;
  lineas: LineaRecepcionPayload[];
}

/** Resultado del ingreso de stock en Inventario para una recepción */
export interface IngresoInventario {
  registrado: boolean;
  id_movimiento_ingreso?: number;
  motivo?: string;
}

export interface Empleado {
  id_empleado: number;
  nombre: string;
  cargo: string;
}

/** Bodega de Inventario */
export interface Bodega {
  id_bodega: number;
  nombre_bodega: string;
  ubicacion_fisica: string;
}

export interface DetalleRecepcion {
  id: number;
  recepcion_id: number;
  id_producto: number;
  id_bodega?: number | null;
  cantidad_esperada: number;
  cantidad_recibida: number;
  cantidad_danada: number;
  motivo_dano?: string | null;
  sku?: string;
  nombre_producto?: string;
}

export interface RecepcionRegistro {
  id: number;
  id_oc: number;
  id_proveedor?: number | null;
  nro_guia_proveedor?: string | null;
  id_empleado_receptor: number;
  nombre_empleado?: string | null;
  fecha_recepcion: string;
  estado: string;
  observacion?: string;
  proveedor?: string | null;
  detalles: DetalleRecepcion[];
}

export interface FiltrosKpis {
  desde?: string;
  hasta?: string;
  transportista_id?: number;
  incluir_historicas?: boolean;
}

export interface SerieMensualKpi {
  periodo: string;
  guias: number;
  entregadas: number;
  evaluables_otd: number;
  a_tiempo: number;
  otd_pct: number | null;
  con_falla: number;
  costo_total: number;
  costo_promedio: number;
}

export interface DesgloseTransportistaKpi {
  transportista_id: number;
  nombre: string;
  guias: number;
  entregadas: number;
  evaluables_otd: number;
  a_tiempo: number;
  otd_pct: number | null;
  con_falla: number;
  tasa_falla_pct: number;
  costo_total: number;
  costo_promedio: number;
  dias_transito_prom: number | null;
  pct_cobrado_volumen: number;
}

export interface DesgloseComunaKpi {
  comuna: string;
  region: string;
  guias: number;
  entregadas: number;
  a_tiempo: number;
  otd_pct: number | null;
  con_falla: number;
  costo_total: number;
  costo_promedio: number;
}

export interface DistribucionEstadoKpi {
  estado: string;
  cantidad: number;
  porcentaje: number;
}

export interface MotivoDanoKpi {
  motivo: string;
  unidades: number;
  ocurrencias: number;
}

export interface ResumenKpisLogistica {
  resumen: {
    total_guias: number;
    guias_entregadas: number;
    guias_en_curso: number;
    guias_con_falla: number;
    guias_error_stock: number;
    evaluables_otd: number;
    entregas_a_tiempo: number;
    otd_pct: number | null;
    entregas_primer_intento: number;
    fadr_pct: number | null;
    tasa_falla_pct: number;
    lead_time_transito_horas_prom: number | null;
    lead_time_transito_dias_prom: number | null;
    lead_time_preparacion_horas_prom: number | null;
    costo_total_fletes: number;
    costo_promedio_flete: number;
    costo_por_kg_cobrado: number;
    peso_real_total_kg: number;
    peso_volumetrico_total_kg: number;
    peso_cobrado_total_kg: number;
    pct_cobrado_por_volumen: number;
    incidencias_total: number;
    incidencias_derivadas_postventa: number;
    incidencias_resueltas: number;
  };
  picking: {
    total_ots: number;
    ots_cerradas: number;
    ots_parciales: number;
    ots_pendientes: number;
    ots_en_proceso: number;
    unidades_solicitadas: number;
    unidades_recolectadas: number;
    fill_rate_pct: number | null;
  };
  recepcion: {
    total_recepciones: number;
    recepciones_conformes: number;
    recepciones_con_observacion: number;
    tasa_conformidad_pct: number | null;
    unidades_esperadas: number;
    unidades_recibidas: number;
    unidades_danadas: number;
    unidades_aptas: number;
    tasa_dano_pct: number | null;
    motivos_dano: MotivoDanoKpi[];
  };
  series: {
    por_mes: SerieMensualKpi[];
    por_transportista: DesgloseTransportistaKpi[];
    por_comuna: DesgloseComunaKpi[];
    por_estado: DistribucionEstadoKpi[];
  };
  meta: {
    generado_en: string;
    fuente: 'postgresql' | 'fallback';
    filtros_aplicados: {
      desde: string | null;
      hasta: string | null;
      transportista_id: number | null;
      incluir_historicas: boolean;
    };
    guias_historicas_incluidas: number;
    vistas_powerbi: string[];
  };
}

export * from './auth';

