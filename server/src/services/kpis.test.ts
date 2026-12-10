import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { calcularDashboardKpis, type DatosCrudosKpis } from '../domain/kpis.js';
import { LogisticaService, ValidationError } from './logistica.service.js';
import { authService } from './auth.service.js';
import { requerirPermiso } from '../middleware/auth.middleware.js';

function datosBase(): DatosCrudosKpis {
  return {
    fuente: 'postgresql',
    guias: [
      {
        id: 'GD-52301',
        ot_id: 'OT-4091',
        transportista_id: 1,
        servicio_id: 1,
        num_seguimiento: 'CHX-001',
        estado_actual: 'Entregado conforme',
        fecha_emision: '2026-10-10T10:00:00.000Z',
        costo_envio: 12000,
        peso_real_total_kg: 5,
        peso_volumetrico_total_kg: 8, // cobrado por volumen
        transportista: { id: 1, nombre: 'Chilexpress' },
        servicio: { id: 1, nombre: 'Prioritario 24h', dias_transito_comprometidos: 1 },
        direccion: { comuna: { id: 101, nombre: 'La Serena', region: { id: 5, nombre: 'Coquimbo' } } },
        ot: { id: 'OT-4091', fecha_creacion: '2026-10-10T06:00:00.000Z' }, // 4 hrs prep
        eventos: [
          { estado: 'Preparado', fecha_hora: '2026-10-10T10:00:00.000Z' },
          { estado: 'Despachado', fecha_hora: '2026-10-10T12:00:00.000Z' },
          { estado: 'Entregado conforme', fecha_hora: '2026-10-11T06:00:00.000Z' }, // 18 hrs <= 24h (A tiempo, 1er intento)
        ],
        incidencias: [],
      },
      {
        id: 'GD-HIST-0001',
        ot_id: 'OT-HIST-0001',
        transportista_id: 2,
        servicio_id: 4,
        num_seguimiento: 'HIST-STK-0001',
        estado_actual: 'Entregado conforme',
        fecha_emision: '2026-08-15T10:00:00.000Z',
        costo_envio: 9000,
        peso_real_total_kg: 6,
        peso_volumetrico_total_kg: 4, // cobrado por peso real
        transportista: { id: 2, nombre: 'Starken' },
        servicio: { id: 4, nombre: 'Normal 48h', dias_transito_comprometidos: 2 },
        direccion: { comuna: { id: 201, nombre: 'Santiago Centro', region: { id: 7, nombre: 'RM' } } },
        ot: { id: 'OT-HIST-0001', fecha_creacion: '2026-08-15T02:00:00.000Z' }, // 8 hrs prep
        eventos: [
          { estado: 'Preparado', fecha_hora: '2026-08-15T10:00:00.000Z' },
          { estado: 'Despachado', fecha_hora: '2026-08-15T12:00:00.000Z' },
          { estado: 'Entrega Fallida', fecha_hora: '2026-08-17T10:00:00.000Z' },
          { estado: 'Entregado conforme', fecha_hora: '2026-08-18T12:00:00.000Z' }, // 72 hrs > 48h (Atrasada, con falla)
        ],
        incidencias: [{ id: 1, id_caso_postventa: 77, resuelta: false }],
      },
      {
        id: 'GD-52302',
        ot_id: 'OT-4092',
        transportista_id: 1,
        servicio_id: 1,
        num_seguimiento: 'CHX-002',
        estado_actual: 'En tránsito',
        fecha_emision: '2026-10-12T10:00:00.000Z',
        costo_envio: 6000,
        peso_real_total_kg: 3,
        peso_volumetrico_total_kg: 4, // cobrado por volumen
        transportista: { id: 1, nombre: 'Chilexpress' },
        servicio: { id: 1, nombre: 'Prioritario 24h', dias_transito_comprometidos: 1 },
        direccion: { comuna: { id: 101, nombre: 'La Serena', region: { id: 5, nombre: 'Coquimbo' } } },
        ot: { id: 'OT-4092', fecha_creacion: '2026-10-12T04:00:00.000Z' }, // 6 hrs prep
        eventos: [
          { estado: 'Preparado', fecha_hora: '2026-10-12T10:00:00.000Z' },
          { estado: 'Despachado', fecha_hora: '2026-10-12T12:00:00.000Z' },
        ],
        incidencias: [],
      },
    ],
    ots: [
      {
        id: 'OT-4091',
        estado: 'CERRADO',
        fecha_creacion: '2026-10-10T06:00:00.000Z',
        detalles: [{ cant_solicitada: 10, cant_recolectada: 10 }],
      },
      {
        id: 'OT-4092',
        estado: 'PARCIAL',
        fecha_creacion: '2026-10-12T04:00:00.000Z',
        detalles: [{ cant_solicitada: 10, cant_recolectada: 6 }],
      },
      {
        id: 'OT-HIST-0001',
        estado: 'CERRADO',
        fecha_creacion: '2026-08-15T02:00:00.000Z',
        detalles: [{ cant_solicitada: 5, cant_recolectada: 5 }],
      },
    ],
    recepciones: [
      {
        id: 1,
        fecha_recepcion: '2026-10-05T14:00:00.000Z',
        estado: 'CONFORME',
        detalles: [{ cantidad_esperada: 10, cantidad_recibida: 10, cantidad_danada: 0, motivo_dano: null }],
      },
      {
        id: 2,
        fecha_recepcion: '2026-10-11T15:00:00.000Z',
        estado: 'CON_DANO',
        detalles: [
          { cantidad_esperada: 10, cantidad_recibida: 10, cantidad_danada: 2, motivo_dano: 'Caja aplastada' },
          { cantidad_esperada: 5, cantidad_recibida: 5, cantidad_danada: 1, motivo_dano: 'Sello roto' },
        ],
      },
    ],
  };
}

describe('Sprint 4 · Analítica y KPIs Logísticos (Power BI + ERP)', () => {
  it('calcula OTD, FADR, lead times, costos, eficiencia volumétrica, picking y muelle con precisión', () => {
    const kpi = calcularDashboardKpis(datosBase());

    assert.equal(kpi.resumen.total_guias, 3);
    assert.equal(kpi.resumen.guias_entregadas, 2);
    assert.equal(kpi.resumen.guias_en_curso, 1);
    assert.equal(kpi.resumen.guias_con_falla, 1);
    assert.equal(kpi.resumen.evaluables_otd, 2);
    assert.equal(kpi.resumen.entregas_a_tiempo, 1);
    assert.equal(kpi.resumen.otd_pct, 50);
    assert.equal(kpi.resumen.entregas_primer_intento, 1);
    assert.equal(kpi.resumen.fadr_pct, 50);
    assert.equal(kpi.resumen.tasa_falla_pct, 33.3);
    // Lead time tránsito: (18 + 72) / 2 = 45 hrs = 1.88 días
    assert.equal(kpi.resumen.lead_time_transito_horas_prom, 45);
    assert.equal(kpi.resumen.lead_time_transito_dias_prom, 1.88);
    // Lead time prep: (4 + 8 + 6) / 3 = 6 hrs
    assert.equal(kpi.resumen.lead_time_preparacion_horas_prom, 6);
    // Costos y pesos: 12000 + 9000 + 6000 = 27000; cobrado = 8 + 6 + 4 = 18 kg; 2/3 cobrado por volumen
    assert.equal(kpi.resumen.costo_total_fletes, 27000);
    assert.equal(kpi.resumen.costo_promedio_flete, 9000);
    assert.equal(kpi.resumen.peso_cobrado_total_kg, 18);
    assert.equal(kpi.resumen.costo_por_kg_cobrado, 1500);
    assert.equal(kpi.resumen.pct_cobrado_por_volumen, 66.7);
    assert.equal(kpi.resumen.incidencias_total, 1);
    assert.equal(kpi.resumen.incidencias_derivadas_postventa, 1);

    // Picking: 21 recolectadas / 25 solicitadas = 84%
    assert.equal(kpi.picking.total_ots, 3);
    assert.equal(kpi.picking.ots_cerradas, 2);
    assert.equal(kpi.picking.ots_parciales, 1);
    assert.equal(kpi.picking.fill_rate_pct, 84);

    // Recepción en muelle: 1/2 conforme = 50%, 3 dañadas / 25 recibidas = 12%
    assert.equal(kpi.recepcion.total_recepciones, 2);
    assert.equal(kpi.recepcion.tasa_conformidad_pct, 50);
    assert.equal(kpi.recepcion.unidades_danadas, 3);
    assert.equal(kpi.recepcion.unidades_aptas, 22);
    assert.equal(kpi.recepcion.tasa_dano_pct, 12);
    assert.equal(kpi.recepcion.motivos_dano[0].motivo, 'Caja aplastada');
    assert.equal(kpi.recepcion.motivos_dano[0].unidades, 2);

    // Series y metadatos
    assert.deepEqual(kpi.series.por_mes.map((m) => m.periodo), ['2026-08', '2026-10']);
    assert.equal(kpi.series.por_transportista.length, 2);
    assert.equal(kpi.meta.guias_historicas_incluidas, 1);
    assert.ok(kpi.meta.vistas_powerbi.includes('logistica.v_kpi_despachos'));
  });

  it('filtra correctamente por excluir carga histórica, rango de fechas y transportista', () => {
    const sinHist = calcularDashboardKpis(datosBase(), { incluir_historicas: false });
    assert.equal(sinHist.resumen.total_guias, 2);
    assert.equal(sinHist.picking.total_ots, 2);
    assert.equal(sinHist.resumen.otd_pct, 100);
    assert.equal(sinHist.meta.guias_historicas_incluidas, 0);

    const soloStarken = calcularDashboardKpis(datosBase(), { transportista_id: 2 });
    assert.equal(soloStarken.resumen.total_guias, 1);
    assert.equal(soloStarken.series.por_transportista[0].nombre, 'Starken');

    const soloOctubre = calcularDashboardKpis(datosBase(), {
      desde: '2026-10-01',
      hasta: '2026-10-31',
    });
    assert.equal(soloOctubre.resumen.total_guias, 2);
    assert.deepEqual(soloOctubre.series.por_mes.map((m) => m.periodo), ['2026-10']);
  });

  it('maneja conjuntos vacíos sin NaN ni divisiones por cero', () => {
    const vacio = calcularDashboardKpis({
      fuente: 'postgresql',
      guias: [],
      ots: [],
      recepciones: [],
    });
    assert.equal(vacio.resumen.total_guias, 0);
    assert.equal(vacio.resumen.otd_pct, null);
    assert.equal(vacio.resumen.fadr_pct, null);
    assert.equal(vacio.resumen.costo_promedio_flete, 0);
    assert.equal(vacio.picking.fill_rate_pct, null);
    assert.equal(vacio.recepcion.tasa_dano_pct, null);
  });

  it('valida formato y orden de fechas en LogisticaService.getKpis (400)', async () => {
    const repo = { getDatosParaKpis: async () => datosBase() } as any;
    const service = new LogisticaService(repo);

    await assert.rejects(
      service.getKpis({ desde: '2026/10/01' }),
      (e: any) => e instanceof ValidationError && e.statusCode === 400
    );
    await assert.rejects(
      service.getKpis({ desde: '2026-10-20', hasta: '2026-10-01' }),
      (e: any) => e instanceof ValidationError && e.statusCode === 400
    );
  });

  it('restringe VER_ANALITICA exclusivamente a COORDINADOR_LOGISTICA (403 a operadores)', () => {
    const probar = (rol: 'COORDINADOR_LOGISTICA' | 'OPERADOR_DESPACHO' | 'OPERADOR_RECEPCION') => {
      const req: any = { usuario: authService.getUsuarioPorRol(rol) };
      let status = 200;
      let nextCalled = false;
      const res: any = {
        status(code: number) {
          status = code;
          return this;
        },
        json() {},
      };
      requerirPermiso('VER_ANALITICA')(req, res, () => {
        nextCalled = true;
      });
      return { status, nextCalled };
    };

    assert.deepEqual(probar('COORDINADOR_LOGISTICA'), { status: 200, nextCalled: true });
    assert.deepEqual(probar('OPERADOR_DESPACHO'), { status: 403, nextCalled: false });
    assert.deepEqual(probar('OPERADOR_RECEPCION'), { status: 403, nextCalled: false });
  });
});
