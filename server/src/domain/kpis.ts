/**
 * Lógica de dominio pura para el cálculo de KPIs operativos y gerenciales del módulo
 * de Logística y Transporte (Sprint 4 - Analítica y Power BI).
 *
 * Sin dependencias de Prisma ni red: opera sobre registros ya obtenidos de `logistica.*`.
 */

export interface FiltrosKpis {
  desde?: string; // YYYY-MM-DD (inclusive)
  hasta?: string; // YYYY-MM-DD (inclusive)
  transportista_id?: number;
  incluir_historicas?: boolean; // default true
}

export interface GuiaCrudaKpi {
  id: string;
  ot_id: string;
  transportista_id: number;
  servicio_id: number;
  num_seguimiento: string;
  estado_actual: string;
  fecha_emision: Date | string;
  costo_envio: number | string;
  peso_real_total_kg: number | string;
  peso_volumetrico_total_kg: number | string;
  transportista?: { id: number; nombre: string } | null;
  servicio?: { id: number; nombre: string; dias_transito_comprometidos: number } | null;
  direccion?: {
    comuna?: { id: number; nombre: string; region?: { id: number; nombre: string } | null } | null;
  } | null;
  ot?: { id: string; fecha_creacion?: Date | string | null } | null;
  eventos?: Array<{ estado: string; fecha_hora: Date | string }>;
  incidencias?: Array<{ id: number; id_caso_postventa?: number | null; resuelta?: boolean }>;
}

export interface OtCrudaKpi {
  id: string;
  estado: string;
  fecha_creacion: Date | string;
  detalles?: Array<{ cant_solicitada: number; cant_recolectada: number }>;
}

export interface RecepcionCrudaKpi {
  id: number;
  fecha_recepcion: Date | string;
  estado: string;
  detalles?: Array<{
    cantidad_esperada: number;
    cantidad_recibida: number;
    cantidad_danada: number;
    motivo_dano?: string | null;
  }>;
}

export interface DatosCrudosKpis {
  fuente: 'postgresql' | 'fallback';
  guias: GuiaCrudaKpi[];
  ots: OtCrudaKpi[];
  recepciones: RecepcionCrudaKpi[];
}

export interface SerieMensualKpi {
  periodo: string; // YYYY-MM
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

export const VISTAS_POWERBI = [
  'logistica.v_kpi_despachos',
  'logistica.v_kpi_picking',
  'logistica.v_kpi_recepciones',
  'logistica.v_kpi_recepciones_detalle',
  'logistica.v_kpi_resumen_mensual',
];

const ESTADOS_STOCK = new Set(['Pendiente de stock', 'Error de stock']);
const MS_POR_HORA = 3600 * 1000;
const MS_POR_DIA = 24 * MS_POR_HORA;

function redondear(valor: number, decimales = 2): number {
  const factor = 10 ** decimales;
  return Math.round(valor * factor) / factor;
}

function parseFecha(valor: Date | string | null | undefined): Date | null {
  if (!valor) return null;
  const d = valor instanceof Date ? valor : new Date(valor);
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseLimiteDesde(fecha?: string): Date | null {
  if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) return null;
  return new Date(`${fecha.trim()}T00:00:00.000Z`);
}

function parseLimiteHasta(fecha?: string): Date | null {
  if (!fecha || !/^\d{4}-\d{2}-\d{2}$/.test(fecha.trim())) return null;
  return new Date(`${fecha.trim()}T23:59:59.999Z`);
}

function enRango(fecha: Date | null, desde: Date | null, hasta: Date | null): boolean {
  if (!desde && !hasta) return true;
  if (!fecha) return false;
  if (desde && fecha.getTime() < desde.getTime()) return false;
  if (hasta && fecha.getTime() > hasta.getTime()) return false;
  return true;
}

function periodoMes(fecha: Date): string {
  const anio = fecha.getUTCFullYear();
  const mes = String(fecha.getUTCMonth() + 1).padStart(2, '0');
  return `${anio}-${mes}`;
}

function porcentaje(numerador: number, denominador: number): number | null {
  if (denominador <= 0) return null;
  return redondear((numerador / denominador) * 100, 1);
}

/**
 * Calcula todos los KPIs logísticos aplicando los filtros seleccionados.
 */
export function calcularDashboardKpis(
  datos: DatosCrudosKpis,
  filtros: FiltrosKpis = {}
): ResumenKpisLogistica {
  const incluirHistoricas = filtros.incluir_historicas !== false;
  const desde = parseLimiteDesde(filtros.desde);
  const hasta = parseLimiteHasta(filtros.hasta);
  const transportistaId =
    filtros.transportista_id && Number.isInteger(filtros.transportista_id) && filtros.transportista_id > 0
      ? filtros.transportista_id
      : null;

  // 1. Filtrar guías
  const guias = datos.guias.filter((g) => {
    if (!incluirHistoricas && g.id.startsWith('GD-HIST-')) return false;
    if (transportistaId !== null && g.transportista_id !== transportistaId) return false;
    return enRango(parseFecha(g.fecha_emision), desde, hasta);
  });

  // 2. Filtrar OTs
  const ots = datos.ots.filter((ot) => {
    if (!incluirHistoricas && ot.id.startsWith('OT-HIST-')) return false;
    return enRango(parseFecha(ot.fecha_creacion), desde, hasta);
  });

  // 3. Filtrar recepciones
  const recepciones = datos.recepciones.filter((r) =>
    enRango(parseFecha(r.fecha_recepcion), desde, hasta)
  );

  // Acumuladores de despachos
  let guiasEntregadas = 0;
  let guiasEnCurso = 0;
  let guiasConFalla = 0;
  let guiasErrorStock = 0;
  let evaluablesOtd = 0;
  let entregasATiempo = 0;
  let entregasPrimerIntento = 0;
  let guiasHistoricasIncluidas = 0;

  let sumaTransitoHoras = 0;
  let countTransito = 0;
  let sumaPreparacionHoras = 0;
  let countPreparacion = 0;

  let costoTotalFletes = 0;
  let pesoRealTotal = 0;
  let pesoVolTotal = 0;
  let pesoCobradoTotal = 0;
  let guiasCobroVolumen = 0;

  let incidenciasTotal = 0;
  let incidenciasDerivadas = 0;
  let incidenciasResueltas = 0;

  const porMesMap = new Map<
    string,
    { guias: number; entregadas: number; evaluables: number; aTiempo: number; conFalla: number; costo: number }
  >();
  const porTranspMap = new Map<
    number,
    {
      nombre: string;
      guias: number;
      entregadas: number;
      evaluables: number;
      aTiempo: number;
      conFalla: number;
      costo: number;
      sumaDiasTransito: number;
      countTransito: number;
      cobroVolumen: number;
    }
  >();
  const porComunaMap = new Map<
    string,
    {
      comuna: string;
      region: string;
      guias: number;
      entregadas: number;
      evaluables: number;
      aTiempo: number;
      conFalla: number;
      costo: number;
    }
  >();
  const porEstadoMap = new Map<string, number>();

  for (const g of guias) {
    if (g.id.startsWith('GD-HIST-')) guiasHistoricasIncluidas++;

    const estado = g.estado_actual || 'Desconocido';
    porEstadoMap.set(estado, (porEstadoMap.get(estado) ?? 0) + 1);

    const esEntregada = estado === 'Entregado conforme';
    const esTerminal = esEntregada || estado === 'Devuelto';
    if (esEntregada) guiasEntregadas++;
    if (!esTerminal) guiasEnCurso++;
    if (ESTADOS_STOCK.has(estado)) guiasErrorStock++;

    const eventos = g.eventos || [];
    let fechaDespacho: Date | null = null;
    let fechaEntrega: Date | null = null;
    let tuvoFalla = estado === 'Entrega Fallida';

    for (const ev of eventos) {
      const f = parseFecha(ev.fecha_hora);
      if (ev.estado === 'Entrega Fallida') tuvoFalla = true;
      if (ev.estado === 'Despachado' && f && (!fechaDespacho || f < fechaDespacho)) {
        fechaDespacho = f;
      }
      if (ev.estado === 'Entregado conforme' && f && (!fechaEntrega || f > fechaEntrega)) {
        fechaEntrega = f;
      }
    }

    if (tuvoFalla) guiasConFalla++;
    if (esEntregada && !tuvoFalla) entregasPrimerIntento++;

    const fechaEmision = parseFecha(g.fecha_emision);
    const fechaCreacionOt = parseFecha(g.ot?.fecha_creacion);
    if (fechaEmision && fechaCreacionOt && fechaEmision >= fechaCreacionOt) {
      sumaPreparacionHoras += (fechaEmision.getTime() - fechaCreacionOt.getTime()) / MS_POR_HORA;
      countPreparacion++;
    }

    let diasTransito: number | null = null;
    let aTiempo: boolean | null = null;
    if (esEntregada && fechaEntrega && fechaDespacho && fechaEntrega >= fechaDespacho) {
      const diffMs = fechaEntrega.getTime() - fechaDespacho.getTime();
      sumaTransitoHoras += diffMs / MS_POR_HORA;
      countTransito++;
      diasTransito = diffMs / MS_POR_DIA;

      const diasPlazo = g.servicio?.dias_transito_comprometidos;
      if (diasPlazo !== undefined && diasPlazo !== null) {
        evaluablesOtd++;
        aTiempo = diffMs <= diasPlazo * MS_POR_DIA;
        if (aTiempo) entregasATiempo++;
      }
    }

    const costo = Number(g.costo_envio) || 0;
    const pesoReal = Number(g.peso_real_total_kg) || 0;
    const pesoVol = Number(g.peso_volumetrico_total_kg) || 0;
    const pesoCobrado = Math.max(pesoReal, pesoVol);
    const cobroPorVol = pesoVol > pesoReal;

    costoTotalFletes += costo;
    pesoRealTotal += pesoReal;
    pesoVolTotal += pesoVol;
    pesoCobradoTotal += pesoCobrado;
    if (cobroPorVol) guiasCobroVolumen++;

    for (const inc of g.incidencias || []) {
      incidenciasTotal++;
      if (inc.id_caso_postventa !== null && inc.id_caso_postventa !== undefined) incidenciasDerivadas++;
      if (inc.resuelta) incidenciasResueltas++;
    }

    // Serie mensual
    if (fechaEmision) {
      const periodo = periodoMes(fechaEmision);
      const m = porMesMap.get(periodo) ?? {
        guias: 0,
        entregadas: 0,
        evaluables: 0,
        aTiempo: 0,
        conFalla: 0,
        costo: 0,
      };
      m.guias++;
      if (esEntregada) m.entregadas++;
      if (aTiempo !== null) {
        m.evaluables++;
        if (aTiempo) m.aTiempo++;
      }
      if (tuvoFalla) m.conFalla++;
      m.costo += costo;
      porMesMap.set(periodo, m);
    }

    // Por transportista
    const tId = g.transportista?.id ?? g.transportista_id;
    const tNombre = g.transportista?.nombre || `Transportista #${tId}`;
    const tr = porTranspMap.get(tId) ?? {
      nombre: tNombre,
      guias: 0,
      entregadas: 0,
      evaluables: 0,
      aTiempo: 0,
      conFalla: 0,
      costo: 0,
      sumaDiasTransito: 0,
      countTransito: 0,
      cobroVolumen: 0,
    };
    tr.guias++;
    if (esEntregada) tr.entregadas++;
    if (aTiempo !== null) {
      tr.evaluables++;
      if (aTiempo) tr.aTiempo++;
    }
    if (tuvoFalla) tr.conFalla++;
    tr.costo += costo;
    if (diasTransito !== null) {
      tr.sumaDiasTransito += diasTransito;
      tr.countTransito++;
    }
    if (cobroPorVol) tr.cobroVolumen++;
    porTranspMap.set(tId, tr);

    // Por comuna
    const comunaNombre = g.direccion?.comuna?.nombre || 'Sin comuna';
    const regionNombre = g.direccion?.comuna?.region?.nombre || 'Sin región';
    const claveComuna = `${comunaNombre}|${regionNombre}`;
    const co = porComunaMap.get(claveComuna) ?? {
      comuna: comunaNombre,
      region: regionNombre,
      guias: 0,
      entregadas: 0,
      evaluables: 0,
      aTiempo: 0,
      conFalla: 0,
      costo: 0,
    };
    co.guias++;
    if (esEntregada) co.entregadas++;
    if (aTiempo !== null) {
      co.evaluables++;
      if (aTiempo) co.aTiempo++;
    }
    if (tuvoFalla) co.conFalla++;
    co.costo += costo;
    porComunaMap.set(claveComuna, co);
  }

  // Acumuladores de Picking
  let otsCerradas = 0;
  let otsParciales = 0;
  let otsPendientes = 0;
  let otsEnProceso = 0;
  let unidadesSolicitadas = 0;
  let unidadesRecolectadas = 0;

  for (const ot of ots) {
    if (ot.estado === 'CERRADO') otsCerradas++;
    else if (ot.estado === 'PARCIAL') otsParciales++;
    else if (ot.estado === 'PENDIENTE') otsPendientes++;
    else if (ot.estado === 'EN_PROCESO') otsEnProceso++;

    for (const det of ot.detalles || []) {
      unidadesSolicitadas += Number(det.cant_solicitada) || 0;
      unidadesRecolectadas += Number(det.cant_recolectada) || 0;
    }
  }

  // Acumuladores de Recepción en Muelle
  let recepcionesConformes = 0;
  let recEsperadas = 0;
  let recRecibidas = 0;
  let recDanadas = 0;
  const motivosMap = new Map<string, { unidades: number; ocurrencias: number }>();

  for (const rec of recepciones) {
    if ((rec.estado || '').toUpperCase() === 'CONFORME') recepcionesConformes++;
    for (const det of rec.detalles || []) {
      const esp = Number(det.cantidad_esperada) || 0;
      const rcv = Number(det.cantidad_recibida) || 0;
      const dan = Number(det.cantidad_danada) || 0;
      recEsperadas += esp;
      recRecibidas += rcv;
      recDanadas += dan;
      if (dan > 0) {
        const motivo = (det.motivo_dano || '').trim() || 'Sin motivo especificado';
        const actual = motivosMap.get(motivo) ?? { unidades: 0, ocurrencias: 0 };
        actual.unidades += dan;
        actual.ocurrencias += 1;
        motivosMap.set(motivo, actual);
      }
    }
  }

  const totalGuias = guias.length;
  const unidadesAptas = Math.max(0, recRecibidas - recDanadas);
  const leadTimeTransitoHoras = countTransito > 0 ? redondear(sumaTransitoHoras / countTransito, 1) : null;

  const porMes: SerieMensualKpi[] = [...porMesMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([periodo, v]) => ({
      periodo,
      guias: v.guias,
      entregadas: v.entregadas,
      evaluables_otd: v.evaluables,
      a_tiempo: v.aTiempo,
      otd_pct: porcentaje(v.aTiempo, v.evaluables),
      con_falla: v.conFalla,
      costo_total: Math.round(v.costo),
      costo_promedio: v.guias > 0 ? Math.round(v.costo / v.guias) : 0,
    }));

  const porTransportista: DesgloseTransportistaKpi[] = [...porTranspMap.entries()]
    .map(([id, v]) => ({
      transportista_id: id,
      nombre: v.nombre,
      guias: v.guias,
      entregadas: v.entregadas,
      evaluables_otd: v.evaluables,
      a_tiempo: v.aTiempo,
      otd_pct: porcentaje(v.aTiempo, v.evaluables),
      con_falla: v.conFalla,
      tasa_falla_pct: redondear(v.guias > 0 ? (v.conFalla / v.guias) * 100 : 0, 1),
      costo_total: Math.round(v.costo),
      costo_promedio: v.guias > 0 ? Math.round(v.costo / v.guias) : 0,
      dias_transito_prom: v.countTransito > 0 ? redondear(v.sumaDiasTransito / v.countTransito, 2) : null,
      pct_cobrado_volumen: redondear(v.guias > 0 ? (v.cobroVolumen / v.guias) * 100 : 0, 1),
    }))
    .sort((a, b) => b.guias - a.guias);

  const porComuna: DesgloseComunaKpi[] = [...porComunaMap.values()]
    .map((v) => ({
      comuna: v.comuna,
      region: v.region,
      guias: v.guias,
      entregadas: v.entregadas,
      a_tiempo: v.aTiempo,
      otd_pct: porcentaje(v.aTiempo, v.evaluables),
      con_falla: v.conFalla,
      costo_total: Math.round(v.costo),
      costo_promedio: v.guias > 0 ? Math.round(v.costo / v.guias) : 0,
    }))
    .sort((a, b) => b.guias - a.guias);

  const porEstado: DistribucionEstadoKpi[] = [...porEstadoMap.entries()]
    .map(([estado, cantidad]) => ({
      estado,
      cantidad,
      porcentaje: redondear(totalGuias > 0 ? (cantidad / totalGuias) * 100 : 0, 1),
    }))
    .sort((a, b) => b.cantidad - a.cantidad);

  const motivosDano: MotivoDanoKpi[] = [...motivosMap.entries()]
    .map(([motivo, v]) => ({ motivo, unidades: v.unidades, ocurrencias: v.ocurrencias }))
    .sort((a, b) => b.unidades - a.unidades);

  return {
    resumen: {
      total_guias: totalGuias,
      guias_entregadas: guiasEntregadas,
      guias_en_curso: guiasEnCurso,
      guias_con_falla: guiasConFalla,
      guias_error_stock: guiasErrorStock,
      evaluables_otd: evaluablesOtd,
      entregas_a_tiempo: entregasATiempo,
      otd_pct: porcentaje(entregasATiempo, evaluablesOtd),
      entregas_primer_intento: entregasPrimerIntento,
      fadr_pct: porcentaje(entregasPrimerIntento, guiasEntregadas),
      tasa_falla_pct: redondear(totalGuias > 0 ? (guiasConFalla / totalGuias) * 100 : 0, 1),
      lead_time_transito_horas_prom: leadTimeTransitoHoras,
      lead_time_transito_dias_prom:
        leadTimeTransitoHoras !== null ? redondear(leadTimeTransitoHoras / 24, 2) : null,
      lead_time_preparacion_horas_prom:
        countPreparacion > 0 ? redondear(sumaPreparacionHoras / countPreparacion, 1) : null,
      costo_total_fletes: Math.round(costoTotalFletes),
      costo_promedio_flete: totalGuias > 0 ? Math.round(costoTotalFletes / totalGuias) : 0,
      costo_por_kg_cobrado:
        pesoCobradoTotal > 0 ? Math.round(costoTotalFletes / pesoCobradoTotal) : 0,
      peso_real_total_kg: redondear(pesoRealTotal, 2),
      peso_volumetrico_total_kg: redondear(pesoVolTotal, 2),
      peso_cobrado_total_kg: redondear(pesoCobradoTotal, 2),
      pct_cobrado_por_volumen: redondear(
        totalGuias > 0 ? (guiasCobroVolumen / totalGuias) * 100 : 0,
        1
      ),
      incidencias_total: incidenciasTotal,
      incidencias_derivadas_postventa: incidenciasDerivadas,
      incidencias_resueltas: incidenciasResueltas,
    },
    picking: {
      total_ots: ots.length,
      ots_cerradas: otsCerradas,
      ots_parciales: otsParciales,
      ots_pendientes: otsPendientes,
      ots_en_proceso: otsEnProceso,
      unidades_solicitadas: unidadesSolicitadas,
      unidades_recolectadas: unidadesRecolectadas,
      fill_rate_pct: porcentaje(unidadesRecolectadas, unidadesSolicitadas),
    },
    recepcion: {
      total_recepciones: recepciones.length,
      recepciones_conformes: recepcionesConformes,
      recepciones_con_observacion: Math.max(0, recepciones.length - recepcionesConformes),
      tasa_conformidad_pct: porcentaje(recepcionesConformes, recepciones.length),
      unidades_esperadas: recEsperadas,
      unidades_recibidas: recRecibidas,
      unidades_danadas: recDanadas,
      unidades_aptas: unidadesAptas,
      tasa_dano_pct: porcentaje(recDanadas, recRecibidas),
      motivos_dano: motivosDano,
    },
    series: {
      por_mes: porMes,
      por_transportista: porTransportista,
      por_comuna: porComuna,
      por_estado: porEstado,
    },
    meta: {
      generado_en: new Date().toISOString(),
      fuente: datos.fuente,
      filtros_aplicados: {
        desde: desde ? filtros.desde!.trim() : null,
        hasta: hasta ? filtros.hasta!.trim() : null,
        transportista_id: transportistaId,
        incluir_historicas: incluirHistoricas,
      },
      guias_historicas_incluidas: guiasHistoricasIncluidas,
      vistas_powerbi: [...VISTAS_POWERBI],
    },
  };
}
