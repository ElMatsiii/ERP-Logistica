import React, { useState, useEffect, useCallback } from 'react';
import {
  BarChart3,
  RefreshCw,
  Download,
  AlertTriangle,
  Clock,
  CheckCircle2,
  Truck,
  PackageCheck,
  Inbox,
  Scale,
  MapPin,
  Database,
  Copy,
  Check,
  ExternalLink,
  Filter,
  RotateCcw,
  Layers,
  ShieldAlert,
} from 'lucide-react';
import {
  ResumenKpisLogistica,
  Transportista,
  SerieMensualKpi,
} from '../types';
import { fetchKpis, fetchTransportistas, invalidarCache } from '../api/logisticaApi';
import { urlPowerBiEnv, validarUrlPowerBi } from '../config';

const STORAGE_POWERBI_URL = 'lesgo_logistica_powerbi_embed_url';
const META_OTD_PCT = 90;

const COLOR_ESTADO: Record<string, string> = {
  'Entregado conforme': 'bg-emerald-500',
  'En tránsito': 'bg-sky-500',
  Despachado: 'bg-blue-600',
  Preparado: 'bg-amber-500',
  'Entrega Fallida': 'bg-rose-600',
  Devuelto: 'bg-slate-500',
  'Error de stock': 'bg-red-700',
  'Pendiente de stock': 'bg-orange-400',
};

function formatoCLP(valor: number): string {
  return `$${Math.round(valor).toLocaleString('es-CL')}`;
}

function formatoPct(valor: number | null): string {
  return valor === null ? 'Sin datos' : `${valor.toFixed(1)}%`;
}

function etiquetaPeriodo(periodo: string): string {
  const [anio, mes] = periodo.split('-');
  const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const idx = Number(mes) - 1;
  return idx >= 0 && idx < 12 ? `${meses[idx]} ${anio.slice(2)}` : periodo;
}

/** Skeleton proporcional al layout real del tablero */
const SkeletonTablero: React.FC = () => (
  <div className="space-y-6 animate-pulse" aria-label="Cargando indicadores de analítica">
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-4 h-52 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
        <div className="h-3.5 w-36 bg-slate-200 rounded" />
        <div className="h-12 w-32 bg-slate-200 rounded" />
        <div className="space-y-2">
          <div className="h-2.5 w-full bg-slate-100 rounded-full" />
          <div className="h-3 w-48 bg-slate-100 rounded" />
        </div>
      </div>
      <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 bg-white border border-slate-200 rounded-xl p-4 flex flex-col justify-between">
            <div className="h-3 w-32 bg-slate-200 rounded" />
            <div className="h-7 w-28 bg-slate-200 rounded" />
            <div className="h-2.5 w-44 bg-slate-100 rounded" />
          </div>
        ))}
      </div>
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      <div className="lg:col-span-7 h-72 bg-white border border-slate-200 rounded-xl p-5" />
      <div className="lg:col-span-5 h-72 bg-white border border-slate-200 rounded-xl p-5" />
    </div>
    <div className="h-56 bg-white border border-slate-200 rounded-xl p-5" />
  </div>
);

/** Gráfico SVG interactivo: volumen mensual (barras) + tendencia OTD % (línea) */
const GraficoEvolucionMensual: React.FC<{ series: SerieMensualKpi[] }> = ({ series }) => {
  const [activoIdx, setActivoIdx] = useState<number | null>(null);

  if (series.length === 0) {
    return (
      <div className="h-56 flex flex-col items-center justify-center text-slate-400 text-sm">
        <BarChart3 className="w-8 h-8 mb-2 opacity-40" />
        <span>Sin despachos en el período seleccionado</span>
      </div>
    );
  }

  const width = 560;
  const height = 220;
  const padL = 38;
  const padR = 38;
  const padT = 18;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const maxGuias = Math.max(...series.map((s) => s.guias), 1);
  const stepX = plotW / series.length;
  const barW = Math.min(36, Math.max(14, stepX * 0.48));

  const puntosOtd = series
    .map((s, idx) => {
      if (s.otd_pct === null) return null;
      const cx = padL + stepX * idx + stepX / 2;
      const cy = padT + plotH * (1 - s.otd_pct / 100);
      return { cx, cy, valor: s.otd_pct, idx };
    })
    .filter((p): p is { cx: number; cy: number; valor: number; idx: number } => p !== null);

  const pathOtd = puntosOtd
    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.cx.toFixed(1)} ${p.cy.toFixed(1)}`)
    .join(' ');

  const metaY = padT + plotH * (1 - META_OTD_PCT / 100);
  const itemActivo = activoIdx !== null ? series[activoIdx] : null;

  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-3 text-xs text-slate-500 flex-wrap">
        <div className="flex items-center space-x-4">
          <span className="inline-flex items-center space-x-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-slate-800 inline-block" />
            <span>Guías emitidas</span>
          </span>
          <span className="inline-flex items-center space-x-1.5">
            <span className="w-2.5 h-0.5 bg-[#e52521] inline-block" />
            <span>OTD (%)</span>
          </span>
          <span className="inline-flex items-center space-x-1.5">
            <span className="w-3 border-t border-dashed border-emerald-500 inline-block" />
            <span>Meta SLA {META_OTD_PCT}%</span>
          </span>
        </div>
        {itemActivo ? (
          <div className="font-mono text-[11px] bg-slate-900 text-white px-2.5 py-1 rounded-md">
            {etiquetaPeriodo(itemActivo.periodo)}: {itemActivo.guias} guías · OTD {formatoPct(itemActivo.otd_pct)} · {formatoCLP(itemActivo.costo_total)}
          </div>
        ) : (
          <span className="text-[11px] text-slate-400">Pasa el cursor sobre un mes para ver el detalle</span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-56 overflow-visible select-none"
        role="img"
        aria-label="Evolución mensual de guías emitidas y cumplimiento OTD"
      >
        {/* Líneas guía horizontales */}
        {[0, 0.25, 0.5, 0.75, 1].map((f) => {
          const y = padT + plotH * (1 - f);
          const labelVol = Math.round(maxGuias * f);
          const labelPct = Math.round(f * 100);
          return (
            <g key={f}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#e2e8f0" strokeWidth="1" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
                {labelVol}
              </text>
              <text x={width - padR + 6} y={y + 3} textAnchor="start" className="fill-slate-400 text-[10px] font-mono">
                {labelPct}%
              </text>
            </g>
          );
        })}

        {/* Línea de meta OTD 90% */}
        <line
          x1={padL}
          y1={metaY}
          x2={width - padR}
          y2={metaY}
          stroke="#10b981"
          strokeWidth="1.2"
          strokeDasharray="4 4"
        />

        {/* Barras de volumen */}
        {series.map((s, idx) => {
          const cx = padL + stepX * idx + stepX / 2;
          const barH = Math.max(2, (s.guias / maxGuias) * plotH);
          const y = padT + plotH - barH;
          const esActivo = activoIdx === idx;
          return (
            <g
              key={s.periodo}
              onMouseEnter={() => setActivoIdx(idx)}
              onMouseLeave={() => setActivoIdx(null)}
              className="cursor-pointer"
            >
              <rect
                x={cx - stepX / 2}
                y={padT}
                width={stepX}
                height={plotH}
                fill={esActivo ? '#f8fafc' : 'transparent'}
              />
              <rect
                x={cx - barW / 2}
                y={y}
                width={barW}
                height={barH}
                rx="3"
                fill={esActivo ? '#0f172a' : '#334155'}
                opacity={activoIdx === null || esActivo ? 0.9 : 0.45}
              />
              <text
                x={cx}
                y={height - 10}
                textAnchor="middle"
                className={`text-[10px] font-mono ${esActivo ? 'fill-slate-900 font-bold' : 'fill-slate-500'}`}
              >
                {etiquetaPeriodo(s.periodo)}
              </text>
            </g>
          );
        })}

        {/* Línea OTD % */}
        {pathOtd && (
          <path
            d={pathOtd}
            fill="none"
            stroke="#e52521"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {puntosOtd.map((p) => (
          <circle
            key={p.idx}
            cx={p.cx}
            cy={p.cy}
            r={activoIdx === p.idx ? 5 : 3.5}
            fill="#ffffff"
            stroke="#e52521"
            strokeWidth="2.2"
            pointerEvents="none"
          />
        ))}
      </svg>
    </div>
  );
};

export const AnaliticaKpis: React.FC = () => {
  const [subVista, setSubVista] = useState<'tablero' | 'powerbi'>('tablero');
  const [datos, setDatos] = useState<ResumenKpisLogistica | null>(null);
  const [transportistas, setTransportistas] = useState<Transportista[]>([]);
  const [cargando, setCargando] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // Filtros interactivos
  const [desde, setDesde] = useState<string>('');
  const [hasta, setHasta] = useState<string>('');
  const [transportistaId, setTransportistaId] = useState<string>('');
  const [incluirHistoricas, setIncluirHistoricas] = useState<boolean>(true);

  // Power BI Embed URL (desde .env o guardada localmente por el coordinador)
  const envPowerBiUrl = urlPowerBiEnv();
  const [powerBiGuardada, setPowerBiGuardada] = useState<string | null>(() => {
    try {
      return validarUrlPowerBi(localStorage.getItem(STORAGE_POWERBI_URL));
    } catch {
      return null;
    }
  });
  const [inputPowerBi, setInputPowerBi] = useState<string>('');
  const [errorPowerBi, setErrorPowerBi] = useState<string | null>(null);
  const [copiadaVista, setCopiadaVista] = useState<string | null>(null);

  const powerBiActiva = envPowerBiUrl || powerBiGuardada;

  const cargarKpis = useCallback(
    async (forzar = false) => {
      try {
        setCargando(true);
        setError(null);
        const res = await fetchKpis(
          {
            desde: desde || undefined,
            hasta: hasta || undefined,
            transportista_id: transportistaId ? Number(transportistaId) : undefined,
            incluir_historicas: incluirHistoricas,
          },
          forzar
        );
        setDatos(res);
      } catch (err: any) {
        setError(err?.message || 'No se pudieron calcular los indicadores de logística.');
      } finally {
        setCargando(false);
      }
    },
    [desde, hasta, transportistaId, incluirHistoricas]
  );

  useEffect(() => {
    fetchTransportistas()
      .then((lista) => setTransportistas(lista))
      .catch(() => {});
  }, []);

  useEffect(() => {
    cargarKpis(false);
  }, [cargarKpis]);

  const limpiarFiltros = () => {
    setDesde('');
    setHasta('');
    setTransportistaId('');
    setIncluirHistoricas(true);
  };

  const hayFiltrosActivos = Boolean(desde || hasta || transportistaId || !incluirHistoricas);

  const exportarCsv = () => {
    if (!datos) return;
    const filas: string[][] = [
      ['Seccion', 'Dimension', 'Guias', 'Entregadas', 'OTD_%', 'Con_Falla', 'Tasa_Falla_%', 'Costo_Promedio_CLP', 'Costo_Total_CLP'],
      ...datos.series.por_transportista.map((t) => [
        'Transportista',
        t.nombre,
        String(t.guias),
        String(t.entregadas),
        t.otd_pct !== null ? String(t.otd_pct) : '',
        String(t.con_falla),
        String(t.tasa_falla_pct),
        String(t.costo_promedio),
        String(t.costo_total),
      ]),
      ...datos.series.por_mes.map((m) => [
        'Mensual',
        m.periodo,
        String(m.guias),
        String(m.entregadas),
        m.otd_pct !== null ? String(m.otd_pct) : '',
        String(m.con_falla),
        '',
        String(m.costo_promedio),
        String(m.costo_total),
      ]),
      ...datos.series.por_comuna.map((c) => [
        'Comuna',
        `${c.comuna} (${c.region})`,
        String(c.guias),
        String(c.entregadas),
        c.otd_pct !== null ? String(c.otd_pct) : '',
        String(c.con_falla),
        '',
        String(c.costo_promedio),
        String(c.costo_total),
      ]),
    ];

    const csv = filas
      .map((f) => f.map((celda) => `"${String(celda).replace(/"/g, '""')}"`).join(','))
      .join('\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = `lesgo_kpis_logistica_${new Date().toISOString().slice(0, 10)}.csv`;
    enlace.click();
    URL.revokeObjectURL(url);
  };

  const guardarUrlPowerBi = (e: React.FormEvent) => {
    e.preventDefault();
    const valida = validarUrlPowerBi(inputPowerBi);
    if (!valida) {
      setErrorPowerBi('Ingresa una URL HTTPS válida de Power BI (ej. https://app.powerbi.com/view?r=...).');
      return;
    }
    setErrorPowerBi(null);
    setPowerBiGuardada(valida);
    setInputPowerBi('');
    try {
      localStorage.setItem(STORAGE_POWERBI_URL, valida);
    } catch {
      // Ignorar errores de almacenamiento
    }
  };

  const borrarUrlPowerBi = () => {
    setPowerBiGuardada(null);
    try {
      localStorage.removeItem(STORAGE_POWERBI_URL);
    } catch {
      // Ignorar
    }
  };

  const copiarVista = (vista: string) => {
    navigator.clipboard?.writeText(vista).then(() => {
      setCopiadaVista(vista);
      setTimeout(() => setCopiadaVista(null), 1800);
    });
  };

  const sinDatosOperativos =
    datos !== null &&
    datos.resumen.total_guias === 0 &&
    datos.picking.total_ots === 0 &&
    datos.recepcion.total_recepciones === 0;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-8">
      {/* Encabezado */}
      <div className="mb-6 flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <div className="flex items-center space-x-2">
            <span className="w-2.5 h-2.5 bg-[#e52521] rounded-full inline-block" />
            <span className="text-xs font-bold uppercase tracking-wider text-[#e52521]">
              Inteligencia Operativa · Sprint 4
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
            Analítica Logística y Power BI
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Cumplimiento SLA, costos de flete, cubicación, picking y calidad en muelle alimentados desde el esquema <code className="font-mono text-xs bg-slate-200/70 px-1.5 py-0.5 rounded text-slate-700">logistica</code>.
          </p>
        </div>

        {/* Selector de subvista + acciones */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex bg-white border border-slate-200 rounded-lg p-1 shadow-sm" role="tablist">
            <button
              role="tab"
              aria-selected={subVista === 'tablero'}
              onClick={() => setSubVista('tablero')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                subVista === 'tablero'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Tablero KPI
            </button>
            <button
              role="tab"
              aria-selected={subVista === 'powerbi'}
              onClick={() => setSubVista('powerbi')}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors ${
                subVista === 'powerbi'
                  ? 'bg-slate-900 text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Power BI
            </button>
          </div>

          <button
            onClick={exportarCsv}
            disabled={!datos || cargando}
            className="inline-flex items-center space-x-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e52521]"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar CSV</span>
          </button>

          <button
            onClick={() => {
              invalidarCache('kpis_');
              cargarKpis(true);
            }}
            disabled={cargando}
            className="inline-flex items-center space-x-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 disabled:opacity-50 transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#e52521]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${cargando ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </button>
        </div>
      </div>

      {/* Subvista: Power BI */}
      {subVista === 'powerbi' ? (
        <div className="space-y-6">
          {/* Visor embebido o configuración de URL */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Informe Interactivo de Power BI
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Conecta Power BI Desktop a Neon PostgreSQL mediante las vistas <code className="font-mono">logistica.v_kpi_*</code> y publica el enlace aquí para visualizarlo dentro del ERP.
                </p>
              </div>
              {powerBiActiva && (
                <div className="flex items-center space-x-2">
                  <a
                    href={powerBiActiva}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors"
                  >
                    <span>Abrir en nueva pestaña</span>
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                  {!envPowerBiUrl && powerBiGuardada && (
                    <button
                      onClick={borrarUrlPowerBi}
                      className="px-3 py-1.5 text-xs font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100 transition-colors"
                    >
                      Quitar enlace
                    </button>
                  )}
                </div>
              )}
            </div>

            {powerBiActiva ? (
              <div className="w-full bg-slate-50">
                <iframe
                  title="Informe Power BI - Logística LesGo ERP"
                  src={powerBiActiva}
                  className="w-full h-[640px] border-0"
                  allowFullScreen
                />
              </div>
            ) : (
              <div className="p-6">
                <form onSubmit={guardarUrlPowerBi} className="max-w-2xl space-y-3">
                  <label className="block text-xs font-semibold uppercase tracking-wider text-slate-600">
                    URL de inserción de Power BI (Publicar en la web o Power BI Service)
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="url"
                      value={inputPowerBi}
                      onChange={(e) => setInputPowerBi(e.target.value)}
                      placeholder="https://app.powerbi.com/view?r=..."
                      className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#e52521] focus:border-[#e52521] font-mono"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 bg-[#e52521] hover:bg-red-700 text-white text-sm font-semibold rounded-lg transition-colors shadow-sm"
                    >
                      Cargar informe
                    </button>
                  </div>
                  {errorPowerBi && (
                    <p className="text-xs font-medium text-rose-600">{errorPowerBi}</p>
                  )}
                  <p className="text-xs text-slate-500">
                    También puedes fijar permanentemente la variable <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">VITE_POWERBI_EMBED_URL</code> en <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">client/.env</code>.
                  </p>
                </form>
              </div>
            )}
          </div>

          {/* Vistas SQL disponibles en Neon para Power BI */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-5">
            <div className="flex items-center space-x-2 mb-3">
              <Database className="w-4 h-4 text-[#e52521]" />
              <h3 className="text-sm font-bold text-slate-900">
                Vistas SQL listas en PostgreSQL (esquema logistica)
              </h3>
            </div>
            <p className="text-xs text-slate-500 mb-4">
              Aplica <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded text-slate-700">npm run db:ddl</code> para crear estas 5 vistas idempotentes (<code className="font-mono">db/ddl/006_vistas_kpis_powerbi.sql</code>). Consulta el paso a paso completo y medidas DAX en <code className="font-mono">docs/GUIA_POWER_BI.md</code>.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {(datos?.meta.vistas_powerbi || [
                'logistica.v_kpi_despachos',
                'logistica.v_kpi_picking',
                'logistica.v_kpi_recepciones',
                'logistica.v_kpi_recepciones_detalle',
                'logistica.v_kpi_resumen_mensual',
              ]).map((vista) => (
                <div
                  key={vista}
                  className="flex items-center justify-between px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-lg"
                >
                  <code className="text-xs font-mono font-semibold text-slate-800 truncate">{vista}</code>
                  <button
                    type="button"
                    onClick={() => copiarVista(vista)}
                    title="Copiar nombre de vista"
                    className="ml-2 p-1.5 rounded text-slate-500 hover:text-slate-900 hover:bg-slate-200/70 transition-colors"
                  >
                    {copiadaVista === vista ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        /* Subvista: Tablero Operativo */
        <div className="space-y-6">
          {/* Barra de filtros */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm">
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex items-center space-x-1.5 text-xs font-bold uppercase tracking-wider text-slate-500 mr-1 pb-2">
                <Filter className="w-3.5 h-3.5" />
                <span>Filtros</span>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Desde</label>
                <input
                  type="date"
                  value={desde}
                  onChange={(e) => setDesde(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#e52521]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Hasta</label>
                <input
                  type="date"
                  value={hasta}
                  onChange={(e) => setHasta(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#e52521]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-slate-500 mb-1">Transportista</label>
                <select
                  value={transportistaId}
                  onChange={(e) => setTransportistaId(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#e52521] min-w-[160px]"
                >
                  <option value="">Todos los couriers</option>
                  {transportistas.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.nombre}
                    </option>
                  ))}
                </select>
              </div>

              <label className="inline-flex items-center space-x-2 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={incluirHistoricas}
                  onChange={(e) => setIncluirHistoricas(e.target.checked)}
                  className="rounded border-slate-300 text-[#e52521] focus:ring-[#e52521]"
                />
                <span>Incluir carga histórica</span>
              </label>

              {hayFiltrosActivos && (
                <button
                  type="button"
                  onClick={limpiarFiltros}
                  className="inline-flex items-center space-x-1 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:text-[#e52521] transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Limpiar</span>
                </button>
              )}

              {datos && (
                <div className="ml-auto text-[11px] text-slate-400 font-mono pb-1.5">
                  Fuente: {datos.meta.fuente === 'postgresql' ? 'Neon PostgreSQL' : 'Respaldo local'}
                  {datos.meta.guias_historicas_incluidas > 0 &&
                    ` · ${datos.meta.guias_historicas_incluidas} hist.`}
                </div>
              )}
            </div>
          </div>

          {/* Estado 1: Loading Skeleton */}
          {cargando && !datos ? (
            <SkeletonTablero />
          ) : error ? (
            /* Estado 2: Error */
            <div
              role="alert"
              className="bg-white border border-rose-200 rounded-xl p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex items-start space-x-3">
                <AlertTriangle className="w-5 h-5 text-rose-600 mt-0.5 flex-shrink-0" />
                <div>
                  <h2 className="text-sm font-bold text-slate-900">No se pudieron cargar los KPIs</h2>
                  <p className="text-xs text-slate-600 mt-1">{error}</p>
                </div>
              </div>
              <button
                onClick={() => cargarKpis(true)}
                className="inline-flex items-center space-x-1.5 px-4 py-2 bg-[#e52521] hover:bg-red-700 text-white text-xs font-semibold rounded-lg transition-colors self-start sm:self-auto"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reintentar</span>
              </button>
            </div>
          ) : sinDatosOperativos ? (
            /* Estado 3: Empty State */
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center shadow-sm">
              <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-500 flex items-center justify-center mx-auto mb-3">
                <BarChart3 className="w-6 h-6" />
              </div>
              <h2 className="text-base font-bold text-slate-900">Sin registros para los filtros seleccionados</h2>
              <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
                No existen guías de despacho, OTs de picking ni actas de muelle en el rango consultado.
              </p>
              {hayFiltrosActivos && (
                <button
                  onClick={limpiarFiltros}
                  className="mt-4 inline-flex items-center space-x-1.5 px-4 py-2 bg-[#e52521] hover:bg-red-700 text-white text-xs font-semibold rounded-lg transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Restablecer filtros</span>
                </button>
              )}
            </div>
          ) : datos ? (
            /* Estado 4: Success / Interactivo */
            <>
              {/* Banda principal asimétrica: Tarjeta ancla OTD + 4 métricas operativas */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Ancla OTD (4 columnas) */}
                <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col justify-between">
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
                        Cumplimiento SLA (OTD)
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          datos.resumen.otd_pct === null
                            ? 'bg-slate-100 text-slate-600'
                            : datos.resumen.otd_pct >= META_OTD_PCT
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-amber-50 text-amber-800 border border-amber-200'
                        }`}
                      >
                        Meta {META_OTD_PCT}%
                      </span>
                    </div>

                    <div className="mt-3 flex items-baseline space-x-2">
                      <span className="text-4xl font-extrabold text-slate-900 font-mono tabular-nums tracking-tight">
                        {formatoPct(datos.resumen.otd_pct)}
                      </span>
                      <span className="text-xs text-slate-500 font-mono">
                        ({datos.resumen.entregas_a_tiempo}/{datos.resumen.evaluables_otd} a tiempo)
                      </span>
                    </div>

                    {/* Barra de progreso con marca de meta */}
                    <div className="mt-4 relative h-2.5 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${
                          (datos.resumen.otd_pct ?? 0) >= META_OTD_PCT ? 'bg-emerald-600' : 'bg-[#e52521]'
                        }`}
                        style={{ width: `${Math.min(100, datos.resumen.otd_pct ?? 0)}%` }}
                      />
                    </div>
                  </div>

                  <div className="mt-5 pt-4 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-slate-400 block">Tránsito prom.</span>
                      <span className="font-mono font-bold text-slate-800">
                        {datos.resumen.lead_time_transito_dias_prom !== null
                          ? `${datos.resumen.lead_time_transito_dias_prom} días`
                          : 'N/A'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 block">Preparación prom.</span>
                      <span className="font-mono font-bold text-slate-800">
                        {datos.resumen.lead_time_preparacion_horas_prom !== null
                          ? `${datos.resumen.lead_time_preparacion_horas_prom} hrs`
                          : 'N/A'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Cuadrícula 2x2 de KPIs clave (8 columnas) */}
                <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* FADR y Fallas */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                    <div className="flex items-center justify-between text-slate-500">
                      <span className="text-xs font-semibold">Entrega en 1er Intento (FADR)</span>
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                        {formatoPct(datos.resumen.fadr_pct)}
                      </span>
                      <span className="text-xs font-mono text-rose-600 font-semibold">
                        Falla: {datos.resumen.tasa_falla_pct.toFixed(1)}%
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {datos.resumen.total_guias} guías totales · {datos.resumen.guias_entregadas} entregadas · {datos.resumen.guias_en_curso} en curso
                    </p>
                  </div>

                  {/* Costo de Fletes */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                    <div className="flex items-center justify-between text-slate-500">
                      <span className="text-xs font-semibold">Gasto en Fletes</span>
                      <Truck className="w-4 h-4 text-slate-700" />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                        {formatoCLP(datos.resumen.costo_total_fletes)}
                      </span>
                      <span className="text-xs font-mono text-slate-600">
                        Prom. {formatoCLP(datos.resumen.costo_promedio_flete)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 font-mono">
                      {formatoCLP(datos.resumen.costo_por_kg_cobrado)}/kg cobrado · {datos.resumen.peso_cobrado_total_kg.toLocaleString('es-CL')} kg
                    </p>
                  </div>

                  {/* Picking Fill Rate */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                    <div className="flex items-center justify-between text-slate-500">
                      <span className="text-xs font-semibold">Fill Rate de Picking (OTs)</span>
                      <PackageCheck className="w-4 h-4 text-blue-600" />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                        {formatoPct(datos.picking.fill_rate_pct)}
                      </span>
                      <span className="text-xs font-mono text-slate-600">
                        {datos.picking.unidades_recolectadas}/{datos.picking.unidades_solicitadas} un.
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {datos.picking.total_ots} OTs · {datos.picking.ots_cerradas} cerradas · {datos.picking.ots_parciales} parciales · {datos.picking.ots_pendientes + datos.picking.ots_en_proceso} abiertas
                    </p>
                  </div>

                  {/* Calidad de Recepción en Muelle */}
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between">
                    <div className="flex items-center justify-between text-slate-500">
                      <span className="text-xs font-semibold">Calidad Recepción en Muelle</span>
                      <Inbox className="w-4 h-4 text-amber-600" />
                    </div>
                    <div className="mt-2 flex items-baseline justify-between">
                      <span className="text-2xl font-extrabold text-slate-900 font-mono tabular-nums">
                        {formatoPct(datos.recepcion.tasa_conformidad_pct)}
                      </span>
                      <span className="text-xs font-mono text-rose-600 font-semibold">
                        Daño: {formatoPct(datos.recepcion.tasa_dano_pct)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {datos.recepcion.total_recepciones} actas · {datos.recepcion.unidades_aptas} aptas · {datos.recepcion.unidades_danadas} dañadas
                    </p>
                  </div>
                </div>
              </div>

              {/* Gráficos principales: Evolución Mensual + Estados / Eficiencia Volumétrica */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
                  <div className="flex items-center justify-between mb-2">
                    <h2 className="text-sm font-bold text-slate-900">
                      Evolución Mensual de Despachos y Cumplimiento OTD
                    </h2>
                    <Clock className="w-4 h-4 text-slate-400" />
                  </div>
                  <GraficoEvolucionMensual series={datos.series.por_mes} />
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 shadow-sm flex flex-col justify-between space-y-5">
                  {/* Distribución de estados */}
                  <div>
                    <div className="flex items-center justify-between mb-3">
                      <h2 className="text-sm font-bold text-slate-900">Distribución por Estado</h2>
                      <Layers className="w-4 h-4 text-slate-400" />
                    </div>

                    {datos.series.por_estado.length > 0 ? (
                      <>
                        <div className="h-3 w-full rounded-full overflow-hidden flex bg-slate-100 mb-3">
                          {datos.series.por_estado.map((e) => (
                            <div
                              key={e.estado}
                              style={{ width: `${e.porcentaje}%` }}
                              className={COLOR_ESTADO[e.estado] || 'bg-slate-400'}
                              title={`${e.estado}: ${e.cantidad} (${e.porcentaje}%)`}
                            />
                          ))}
                        </div>
                        <div className="space-y-1.5">
                          {datos.series.por_estado.map((e) => (
                            <div key={e.estado} className="flex items-center justify-between text-xs">
                              <span className="flex items-center space-x-2 text-slate-700">
                                <span
                                  className={`w-2.5 h-2.5 rounded-sm ${COLOR_ESTADO[e.estado] || 'bg-slate-400'}`}
                                />
                                <span>{e.estado}</span>
                              </span>
                              <span className="font-mono text-slate-600 tabular-nums">
                                <strong className="text-slate-900">{e.cantidad}</strong> ({e.porcentaje}%)
                              </span>
                            </div>
                          ))}
                        </div>
                      </>
                    ) : (
                      <p className="text-xs text-slate-400">Sin guías emitidas.</p>
                    )}
                  </div>

                  {/* Eficiencia volumétrica */}
                  <div className="pt-4 border-t border-slate-100">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-500 flex items-center space-x-1.5">
                        <Scale className="w-3.5 h-3.5 text-slate-500" />
                        <span>Eficiencia Volumétrica</span>
                      </span>
                      <span className="text-xs font-mono font-bold text-slate-900">
                        {datos.resumen.pct_cobrado_por_volumen.toFixed(1)}% cobrado por volumen
                      </span>
                    </div>
                    <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-slate-800 rounded-full"
                        style={{ width: `${Math.min(100, datos.resumen.pct_cobrado_por_volumen)}%` }}
                      />
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 font-mono">
                      <span>Peso real: {datos.resumen.peso_real_total_kg.toLocaleString('es-CL')} kg</span>
                      <span>Volumétrico: {datos.resumen.peso_volumetrico_total_kg.toLocaleString('es-CL')} kg</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Tabla comparativa por transportista */}
              <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-bold text-slate-900">Desempeño por Transportista</h2>
                    <p className="text-xs text-slate-500">
                      Comparativa de nivel de servicio, fallas, tránsito real y costo por courier.
                    </p>
                  </div>
                  <span className="text-xs font-mono text-slate-400">
                    {datos.series.por_transportista.length} couriers activos
                  </span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                        <th className="px-5 py-3">Transportista</th>
                        <th className="px-4 py-3 text-right">Guías</th>
                        <th className="px-4 py-3">Cumplimiento OTD</th>
                        <th className="px-4 py-3 text-right">Fallas</th>
                        <th className="px-4 py-3 text-right">Tránsito Prom.</th>
                        <th className="px-4 py-3 text-right">Cobro Vol.</th>
                        <th className="px-4 py-3 text-right">Costo Prom.</th>
                        <th className="px-5 py-3 text-right">Total Fletes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {datos.series.por_transportista.map((t) => (
                        <tr key={t.transportista_id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-5 py-3 font-semibold text-slate-900">{t.nombre}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{t.guias}</td>
                          <td className="px-4 py-3">
                            <div className="flex items-center space-x-2">
                              <div className="w-24 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                                <div
                                  className={`h-full rounded-full ${
                                    t.otd_pct === null
                                      ? 'bg-slate-300'
                                      : t.otd_pct >= META_OTD_PCT
                                      ? 'bg-emerald-600'
                                      : 'bg-amber-500'
                                  }`}
                                  style={{ width: `${Math.min(100, t.otd_pct ?? 0)}%` }}
                                />
                              </div>
                              <span className="font-mono tabular-nums font-semibold text-slate-800">
                                {formatoPct(t.otd_pct)}
                              </span>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            <span className={t.con_falla > 0 ? 'text-rose-600 font-semibold' : 'text-slate-500'}>
                              {t.con_falla} ({t.tasa_falla_pct.toFixed(1)}%)
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                            {t.dias_transito_prom !== null ? `${t.dias_transito_prom} d` : 'N/A'}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">
                            {t.pct_cobrado_volumen.toFixed(0)}%
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                            {formatoCLP(t.costo_promedio)}
                          </td>
                          <td className="px-5 py-3 text-right font-mono tabular-nums font-bold text-slate-900">
                            {formatoCLP(t.costo_total)}
                          </td>
                        </tr>
                      ))}
                      {datos.series.por_transportista.length === 0 && (
                        <tr>
                          <td colSpan={8} className="px-5 py-6 text-center text-slate-400">
                            No hay despachos para mostrar por transportista.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Comunas + Incidencias y Daños en Muelle */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                {/* Top comunas */}
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <div className="flex items-center space-x-2">
                      <MapPin className="w-4 h-4 text-[#e52521]" />
                      <h2 className="text-sm font-bold text-slate-900">Despachos por Comuna</h2>
                    </div>
                    <span className="text-xs text-slate-400 font-mono">
                      Top {Math.min(8, datos.series.por_comuna.length)} destinos
                    </span>
                  </div>
                  <div className="divide-y divide-slate-100">
                    {datos.series.por_comuna.slice(0, 8).map((c) => (
                      <div
                        key={`${c.comuna}-${c.region}`}
                        className="px-5 py-3 flex items-center justify-between text-xs hover:bg-slate-50/70"
                      >
                        <div>
                          <p className="font-semibold text-slate-900">{c.comuna}</p>
                          <p className="text-[11px] text-slate-500">{c.region}</p>
                        </div>
                        <div className="flex items-center space-x-5 font-mono tabular-nums">
                          <span className="text-slate-700">{c.guias} guías</span>
                          <span
                            className={
                              c.otd_pct === null
                                ? 'text-slate-400'
                                : c.otd_pct >= META_OTD_PCT
                                ? 'text-emerald-700 font-semibold'
                                : 'text-amber-700 font-semibold'
                            }
                          >
                            OTD {formatoPct(c.otd_pct)}
                          </span>
                          <span className="font-bold text-slate-900 w-24 text-right">
                            {formatoCLP(c.costo_total)}
                          </span>
                        </div>
                      </div>
                    ))}
                    {datos.series.por_comuna.length === 0 && (
                      <div className="px-5 py-6 text-center text-xs text-slate-400">
                        Sin comunas registradas en este rango.
                      </div>
                    )}
                  </div>
                </div>

                {/* Incidencias Postventa + Pareto Motivos de Daño */}
                <div className="lg:col-span-5 space-y-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
                    <div className="flex items-center justify-between mb-3">
                      <h2 className="text-sm font-bold text-slate-900">Incidencias y Postventa</h2>
                      <ShieldAlert className="w-4 h-4 text-rose-500" />
                    </div>
                    <div className="grid grid-cols-3 gap-3 text-center">
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-100">
                        <span className="block text-xl font-extrabold font-mono text-slate-900">
                          {datos.resumen.incidencias_total}
                        </span>
                        <span className="text-[11px] text-slate-500">Registradas</span>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-100">
                        <span className="block text-xl font-extrabold font-mono text-[#e52521]">
                          {datos.resumen.incidencias_derivadas_postventa}
                        </span>
                        <span className="text-[11px] text-slate-500">Con caso PV</span>
                      </div>
                      <div className="p-3 bg-slate-50 rounded-lg border border-slate-100">
                        <span className="block text-xl font-extrabold font-mono text-emerald-700">
                          {datos.resumen.incidencias_resueltas}
                        </span>
                        <span className="text-[11px] text-slate-500">Resueltas</span>
                      </div>
                    </div>
                  </div>

                  <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm">
                    <h2 className="text-sm font-bold text-slate-900 mb-3">
                      Motivos de Daño en Muelle (Inbound)
                    </h2>
                    {datos.recepcion.motivos_dano.length > 0 ? (
                      <div className="space-y-2.5">
                        {datos.recepcion.motivos_dano.slice(0, 5).map((m) => (
                          <div key={m.motivo} className="text-xs">
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-medium text-slate-700 truncate pr-2">{m.motivo}</span>
                              <span className="font-mono text-rose-700 font-semibold tabular-nums">
                                {m.unidades} un. ({m.ocurrencias} reg.)
                              </span>
                            </div>
                            <div className="h-1.5 bg-slate-100 rounded-full overflow-hidden">
                              <div
                                className="h-full bg-rose-500 rounded-full"
                                style={{
                                  width: `${Math.min(
                                    100,
                                    datos.recepcion.unidades_danadas > 0
                                      ? (m.unidades / datos.recepcion.unidades_danadas) * 100
                                      : 0
                                  )}%`,
                                }}
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-slate-400">
                        Sin unidades dañadas registradas en las recepciones del período.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  );
};
