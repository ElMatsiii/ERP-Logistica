import React, { useState, useEffect, useMemo } from 'react';
import {
  Search,
  Filter,
  Truck,
  Calendar,
  Clock,
  User,
  CheckCircle2,
  AlertCircle,
  PlusCircle,
  RefreshCw,
  X,
  FileText,
  MapPin,
  Package,
  Layers,
  ChevronRight,
  ShieldCheck,
  Send,
  Copy,
  Check,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { GuiaDespacho, Transportista, ESTADOS_STOCK } from '../types';
import {
  fetchTracking,
  fetchTransportistas,
  registrarEventoTracking,
  reintentarStockGuia,
  prepararDerivacionPostventa,
  vincularCasoPostventa,
  type IncidenciaPostventa,
  type PayloadPostventa,
  invalidarCache,
  leerCacheSync,
} from '../api/logisticaApi';
import { StatusBadge } from './StatusBadge';

interface ConsolaTrackingProps {
  initialSearch?: string;
  refreshKey?: number;
}

export const ConsolaTracking: React.FC<ConsolaTrackingProps> = ({ initialSearch = '', refreshKey = 0 }) => {
  const guiasIniciales = leerCacheSync<GuiaDespacho[]>('tracking_') ?? [];
  const transpIniciales = leerCacheSync<Transportista[]>('transportistas') ?? [];

  // Filtros
  const [busqueda, setBusqueda] = useState<string>(initialSearch);
  const [filtroTransportista, setFiltroTransportista] = useState<string>('');
  const [filtroEstado, setFiltroEstado] = useState<string>('');
  const [filtroFecha, setFiltroFecha] = useState<string>('');

  // Datos (lista completa precargada para filtrar en 0 ms en cliente sin round-trips al tipear)
  const [guiasTodas, setGuiasTodas] = useState<GuiaDespacho[]>(guiasIniciales);
  const [transportistas, setTransportistas] = useState<Transportista[]>(transpIniciales);
  const [cargando, setCargando] = useState<boolean>(guiasIniciales.length === 0);
  const [error, setError] = useState<string | null>(null);

  // Guía seleccionada para el Panel Lateral (Split View)
  const [guiaSeleccionada, setGuiaSeleccionada] = useState<GuiaDespacho | null>(guiasIniciales[0] ?? null);

  const { user } = useAuth();

  // Formulario de nuevo evento
  const [nuevoEstado, setNuevoEstado] = useState<string>('En tránsito');
  const [nuevaObservacion, setNuevaObservacion] = useState<string>('');
  const [guardandoEvento, setGuardandoEvento] = useState<boolean>(false);
  const [mensajeExitoEvento, setMensajeExitoEvento] = useState<string | null>(null);
  const [incidenciaPostventa, setIncidenciaPostventa] = useState<IncidenciaPostventa | null>(null);
  const [payloadPostventa, setPayloadPostventa] = useState<PayloadPostventa | null>(null);
  const [preparandoDerivacion, setPreparandoDerivacion] = useState(false);
  const [errorDerivacion, setErrorDerivacion] = useState<string | null>(null);
  const [jsonCopiado, setJsonCopiado] = useState(false);

  // Reintento de la confirmación de stock con Inventario
  const [reintentandoStock, setReintentandoStock] = useState<boolean>(false);
  const [mensajeStock, setMensajeStock] = useState<{ ok: boolean; texto: string } | null>(null);
  const enEsperaStock = !!guiaSeleccionada && ESTADOS_STOCK.includes(guiaSeleccionada.estado_actual);
  const ultimoEvento = guiaSeleccionada?.eventos?.[guiaSeleccionada.eventos.length - 1];

  useEffect(() => {
    setMensajeStock(null);
    setPayloadPostventa(null);
    setErrorDerivacion(null);
    setJsonCopiado(false);
    // Restaurar incidencia ya enviada a Postventa si la guía tiene un caso vinculado en BD
    const incidenciasGuia = guiaSeleccionada?.incidencias ?? [];
    const yaEnviada = incidenciasGuia.find(
      (inc) => inc.tipo === 'ENTREGA_FALLIDA' && inc.id_caso_postventa !== null
    );
    setIncidenciaPostventa(yaEnviada ?? null);
  }, [guiaSeleccionada?.id, guiaSeleccionada?.incidencias]);

  const handlePrepararDerivacion = async () => {
    if (!guiaSeleccionada) return;
    try {
      setPreparandoDerivacion(true);
      setErrorDerivacion(null);
      const derivacion = await prepararDerivacionPostventa(guiaSeleccionada.id);
      let incidenciaFinal = derivacion.incidencia;

      // Confirmar envío y asignar número de caso Postventa (persistido en log_incidencia)
      if (incidenciaFinal.id_caso_postventa === null) {
        await new Promise((resolve) => setTimeout(resolve, 450));
        const idCasoAsignado = 5000 + incidenciaFinal.id;
        incidenciaFinal = await vincularCasoPostventa(incidenciaFinal.id, idCasoAsignado);
      }

      setIncidenciaPostventa(incidenciaFinal);
      setPayloadPostventa(derivacion.payload);

      // Reflejar inmediatamente la incidencia vinculada en la lista y detalle local
      const actualizarIncidenciasGuia = (g: GuiaDespacho): GuiaDespacho => {
        if (g.id !== guiaSeleccionada.id) return g;
        const prev = (g.incidencias ?? []).filter((i) => i.id !== incidenciaFinal.id);
        return { ...g, incidencias: [incidenciaFinal, ...prev] };
      };
      setGuiasTodas((prev) => prev.map(actualizarIncidenciasGuia));
      setGuiaSeleccionada((prev) => (prev ? actualizarIncidenciasGuia(prev) : prev));
    } catch (err: any) {
      setErrorDerivacion(err.message || 'No se pudo enviar la incidencia a Postventa');
    } finally {
      setPreparandoDerivacion(false);
    }
  };

  const handleCopiarPayload = async () => {
    if (!payloadPostventa) return;
    await navigator.clipboard.writeText(JSON.stringify(payloadPostventa, null, 2));
    setJsonCopiado(true);
    setTimeout(() => setJsonCopiado(false), 2000);
  };

  // Filtrado instantáneo en memoria (< 1 ms, sin debounce ni peticiones extra al escribir o filtrar)
  const guias = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    const transp = filtroTransportista.trim().toLowerCase();
    const est = filtroEstado.trim().toLowerCase();
    const fec = filtroFecha.trim();

    if (!q && !transp && !est && !fec) return guiasTodas;

    return guiasTodas.filter((g) => {
      if (est && (g.estado_actual || '').toLowerCase() !== est) return false;
      if (transp && !(g.transportista?.nombre || '').toLowerCase().includes(transp)) return false;
      if (fec) {
        const d = g.fecha_emision ? new Date(g.fecha_emision) : null;
        if (!d || Number.isNaN(d.getTime())) return false;
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        if (`${yyyy}-${mm}-${dd}` !== fec) return false;
      }
      if (q) {
        const hit =
          (g.id || '').toLowerCase().includes(q) ||
          (g.num_seguimiento || '').toLowerCase().includes(q) ||
          (g.ot_id || '').toLowerCase().includes(q) ||
          (g.ot?.cliente_nombre || '').toLowerCase().includes(q) ||
          (g.direccion?.cliente_nombre || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [guiasTodas, busqueda, filtroTransportista, filtroEstado, filtroFecha]);

  // Cargar datos completos de tracking inmediatamente (sin debounce al montar)
  const cargarTracking = async (forzar?: boolean | unknown) => {
    const f = forzar === true;
    try {
      if (guiasTodas.length === 0 || f) setCargando(true);
      setError(null);
      const data = await fetchTracking({}, f);
      setGuiasTodas(data);

      setGuiaSeleccionada((prev) => {
        if (prev) {
          const actualizada = data.find((g) => g.id === prev.id);
          if (actualizada) return actualizada;
        }
        return data[0] ?? null;
      });
    } catch (err: any) {
      console.error(err);
      setError(err.message || 'Error al obtener bitácora de tracking.');
    } finally {
      setCargando(false);
    }
  };

  // Carga inicial inmediata en paralelo (transportistas + guías)
  useEffect(() => {
    cargarTracking(false);
    fetchTransportistas()
      .then((data) => setTransportistas(data))
      .catch((err) => console.error('Error cargando transportistas:', err));
  }, []);

  // Recargar silenciosamente cuando se emite una guía nueva desde Emisión
  useEffect(() => {
    if (refreshKey > 0) {
      cargarTracking(true);
    }
  }, [refreshKey]);

  // Si llega un search inicial desde el prop, actualizarlo y enfocar la guía coincidente
  useEffect(() => {
    if (initialSearch) {
      setBusqueda(initialSearch);
      const q = initialSearch.trim().toLowerCase();
      const coincidencia = guiasTodas.find(
        (g) =>
          (g.num_seguimiento || '').toLowerCase() === q ||
          (g.id || '').toLowerCase() === q
      );
      if (coincidencia) setGuiaSeleccionada(coincidencia);
    }
  }, [initialSearch, guiasTodas]);

  // Vuelve a pedir a Inventario que confirme el egreso de la guía seleccionada
  const handleReintentarStock = async () => {
    if (!guiaSeleccionada) return;
    try {
      setReintentandoStock(true);
      setMensajeStock(null);
      const res = await reintentarStockGuia(guiaSeleccionada.id);
      setMensajeStock({ ok: res.inventario.ok, texto: res.mensaje });
      setGuiaSeleccionada(res.guia);
      setGuiasTodas((prev) => prev.map((item) => (item.id === res.guia.id ? res.guia : item)));
    } catch (err: any) {
      setMensajeStock({ ok: false, texto: err.message || 'Error al reintentar la confirmación de stock.' });
    } finally {
      setReintentandoStock(false);
    }
  };

  // Manejador para registrar nuevo evento append-only
  const handleRegistrarEvento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guiaSeleccionada) return;

    try {
      setGuardandoEvento(true);
      setMensajeExitoEvento(null);

      const res = await registrarEventoTracking(guiaSeleccionada.id, {
        estado: nuevoEstado,
        observacion: nuevaObservacion || `Cambio de estado a "${nuevoEstado}" registrado en bitácora`,
      });

      setMensajeExitoEvento('Evento registrado exitosamente en la bitácora.');
      setNuevaObservacion('');

      // Actualizar la guía activa en el panel lateral y en la lista principal
      setGuiaSeleccionada(res.guia);
      setGuiasTodas((prev) =>
        prev.map((item) => (item.id === res.guia.id ? res.guia : item))
      );

      setTimeout(() => setMensajeExitoEvento(null), 3000);
    } catch (err: any) {
      console.error('Error al registrar evento:', err);
      alert(err.message || 'Error al guardar evento en bitácora.');
    } finally {
      setGuardandoEvento(false);
    }
  };

  const estadosOpciones = [
    'Preparado',
    'Despachado',
    'En tránsito',
    'Entregado conforme',
    'Entrega Fallida',
  ];

  // Para filtrar se suman los estados que asigna el sistema mientras Inventario confirma el egreso.
  // No van en estadosOpciones porque no se registran a mano en la bitácora.
  const estadosFiltro = ['Pendiente de stock', 'Error de stock', ...estadosOpciones];

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-8 animate-in fade-in duration-300">
      
      {/* Encabezado */}
      <div className="mb-6 flex flex-col md:flex-row md:items-center md:justify-between pb-4 border-b border-slate-200 gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <span className="w-3 h-3 bg-[#e52521] rounded-full inline-block"></span>
            <span className="text-xs font-bold uppercase tracking-wider text-[#e52521]">
              Monitoreo y Trazabilidad
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
            Consola de Tracking y Seguimiento
          </h1>
        </div>

        <button
          onClick={() => {
            invalidarCache('tracking');
            cargarTracking(true);
          }}
          disabled={cargando}
          className="inline-flex items-center space-x-2 px-3.5 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-xl hover:bg-slate-50 shadow-sm transition-all"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${cargando ? 'animate-spin' : ''}`} />
          <span>Refrescar Lista</span>
        </button>
      </div>

      {/* ========================================================
          BARRA SUPERIOR CON INPUTS DE FILTRO
         ======================================================== */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-4 mb-6">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          
          {/* Búsqueda por texto libre */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Búsqueda por texto
            </label>
            <div className="relative">
              <input
                type="text"
                placeholder="N° Guía, Tracking, Cliente..."
                value={busqueda}
                onChange={(e) => setBusqueda(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium text-slate-800 placeholder-slate-400 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
              />
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
          </div>

          {/* Filtro por Transportista */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Transportista
            </label>
            <select
              value={filtroTransportista}
              onChange={(e) => setFiltroTransportista(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
            >
              <option value="">Todos los transportistas</option>
              {transportistas.map((t) => (
                <option key={t.id} value={t.nombre}>
                  {t.nombre}
                </option>
              ))}
            </select>
          </div>

          {/* Filtro por Estado */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Estado del Envío
            </label>
            <select
              value={filtroEstado}
              onChange={(e) => setFiltroEstado(e.target.value)}
              className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
            >
              <option value="">Todos los estados</option>
              {estadosFiltro.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          {/* Filtro por Fecha */}
          <div>
            <label className="block text-[11px] font-bold text-slate-500 uppercase tracking-wider mb-1">
              Fecha de Emisión
            </label>
            <div className="relative">
              <input
                type="date"
                value={filtroFecha}
                onChange={(e) => setFiltroFecha(e.target.value)}
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-medium text-slate-800 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
              />
              <Calendar className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
            </div>
          </div>

        </div>

        {(busqueda || filtroTransportista || filtroEstado || filtroFecha) && (
          <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-end text-xs">
            <button
              onClick={() => {
                setBusqueda('');
                setFiltroTransportista('');
                setFiltroEstado('');
                setFiltroFecha('');
              }}
              className="text-[#e52521] font-semibold hover:underline"
            >
              Limpiar todos los filtros
            </button>
          </div>
        )}
      </div>

      {/* ========================================================
          SPLIT VIEW: TABLA PRINCIPAL + PANEL LATERAL DE DETALLE
         ======================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* TABLA PRINCIPAL DE GUÍAS (7 o 12 cols según selección) */}
        <div className={`bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden ${
          guiaSeleccionada ? 'lg:col-span-7' : 'lg:col-span-12'
        }`}>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200 text-[11px] font-bold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">N° Guía / Tracking</th>
                  <th className="py-3 px-4">Pedido / OT</th>
                  <th className="py-3 px-4">Cliente / Comuna</th>
                  <th className="py-3 px-4">Transportista</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4">Fecha</th>
                  <th className="py-3 px-2"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {guias.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-slate-400">
                      <Truck className="w-8 h-8 mx-auto mb-2 opacity-40" />
                      <p className="font-semibold">No se encontraron guías con los filtros aplicados</p>
                      <p className="text-[11px] mt-1">Pruebe modificando los términos de búsqueda.</p>
                    </td>
                  </tr>
                ) : (
                  guias.map((g) => {
                    const isSelected = guiaSeleccionada?.id === g.id;
                    const clienteNombre =
                      g.ot?.cliente_nombre || g.direccion?.cliente_nombre || 'Cliente';
                    const comunaNombre =
                      g.direccion?.comuna?.nombre || 'Comuna Destino';

                    return (
                      <tr
                        key={g.id}
                        onClick={() => setGuiaSeleccionada(g)}
                        className={`cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-red-50/80 font-medium border-l-4 border-l-[#e52521]'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-3.5 px-4 font-mono">
                          <span className="font-bold text-slate-900 block">{g.id}</span>
                          <span className="text-[11px] text-slate-500">{g.num_seguimiento}</span>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-semibold text-slate-800 block">
                            {g.ot?.id_pedido ? `Pedido ${g.ot.id_pedido}` : 'Pedido'}
                          </span>
                          <span className="text-[10px] text-slate-400 font-mono">{g.ot_id}</span>
                        </td>
                        <td className="py-3.5 px-4">
                          <span className="font-bold text-slate-800 block truncate max-w-[140px]">
                            {clienteNombre}
                          </span>
                          <span className="text-[11px] text-slate-500 flex items-center space-x-1">
                            <MapPin className="w-3 h-3 text-red-400 inline" />
                            <span>{comunaNombre}</span>
                          </span>
                        </td>
                        <td className="py-3.5 px-4 font-medium text-slate-700">
                          {g.transportista?.nombre || 'Transportista'}
                        </td>
                        <td className="py-3.5 px-4">
                          <StatusBadge status={g.estado_actual} type="guia" />
                        </td>
                        <td className="py-3.5 px-4 text-slate-500 text-[11px] whitespace-nowrap">
                          {new Date(g.fecha_emision).toLocaleDateString('es-CL')}
                        </td>
                        <td className="py-3.5 px-2 text-right">
                          <ChevronRight className={`w-4 h-4 text-slate-400 ${isSelected ? 'text-[#e52521]' : ''}`} />
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* ========================================================
            PANEL LATERAL DE DETALLE (SPLIT VIEW)
           ======================================================== */}
        {guiaSeleccionada && (
          <div className="lg:col-span-5 bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden sticky top-6 animate-in fade-in slide-in-from-right-4">
            
            {/* Header del Panel Lateral */}
            <div className="bg-slate-50 border-b border-slate-200 p-5 flex items-start justify-between">
              <div>
                <div className="flex items-center space-x-1.5 mb-1">
                  <span className="w-2 h-2 rounded-full bg-[#e52521]"></span>
                  <span className="text-[10px] font-bold font-mono tracking-wider uppercase text-[#e52521]">
                    Detalle del Envío
                  </span>
                </div>
                <h3 className="text-xl font-black tracking-tight font-mono text-slate-900">
                  {guiaSeleccionada.num_seguimiento}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Guía: <strong className="text-slate-800 font-mono">{guiaSeleccionada.id}</strong> · OT: <strong className="text-slate-800 font-mono">{guiaSeleccionada.ot_id}</strong>
                </p>
              </div>

              <div className="flex items-center space-x-2">
                <StatusBadge status={guiaSeleccionada.estado_actual} type="guia" />
                <button
                  onClick={() => setGuiaSeleccionada(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition-colors"
                  title="Cerrar detalle"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-5 space-y-6 max-h-[calc(100vh-140px)] overflow-y-auto">
              
              {/* Información General del Envío */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block font-medium">Destinatario</span>
                  <p className="font-bold text-slate-800 mt-0.5">
                    {guiaSeleccionada.ot?.cliente_nombre || guiaSeleccionada.direccion?.cliente_nombre || 'Cliente'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {guiaSeleccionada.direccion?.calle} #{guiaSeleccionada.direccion?.numero}
                  </p>
                  <p className="text-[11px] text-slate-600 font-semibold">
                    {guiaSeleccionada.direccion?.comuna?.nombre}
                  </p>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block font-medium">Servicio y Costo</span>
                  <p className="font-bold text-slate-800 mt-0.5">
                    {guiaSeleccionada.transportista?.nombre}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {guiaSeleccionada.servicio?.nombre}
                  </p>
                  <p className="text-[11px] font-bold text-emerald-700 mt-1">
                    ${Number(guiaSeleccionada.costo_envio).toLocaleString('es-CL')} CLP
                  </p>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block font-medium">Peso Real Total</span>
                  <p className="text-sm font-extrabold text-slate-900 mt-0.5 font-mono">
                    {Number(guiaSeleccionada.peso_real_total_kg)} kg
                  </p>
                </div>

                <div className="p-3 bg-slate-50 rounded-xl border border-slate-100">
                  <span className="text-slate-400 block font-medium">Peso Volumétrico</span>
                  <p className="text-sm font-extrabold text-slate-900 mt-0.5 font-mono">
                    {Number(guiaSeleccionada.peso_volumetrico_total_kg)} kg
                  </p>
                </div>
              </div>

              {guiaSeleccionada.estado_actual === 'Entrega Fallida' && (
                incidenciaPostventa && incidenciaPostventa.id_caso_postventa !== null ? (
                  <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-xs space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                        <div>
                          <p className="font-bold text-emerald-950">Incidencia enviada a Postventa</p>
                          <p className="text-[11px] text-emerald-800 mt-0.5">
                            El módulo de Postventa recepcionó la derivación y abrió el caso de seguimiento.
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wide bg-emerald-100 text-emerald-800 border border-emerald-200">
                        Enviado
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="rounded-lg bg-white/80 border border-emerald-100 px-3 py-2">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 block font-semibold">
                          Incidencia Logística
                        </span>
                        <span className="text-xs font-extrabold text-slate-900 font-mono">
                          INC-{String(incidenciaPostventa.id).padStart(4, '0')}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/80 border border-emerald-100 px-3 py-2">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 block font-semibold">
                          Caso Postventa
                        </span>
                        <span className="text-xs font-extrabold text-emerald-800 font-mono">
                          #PV-{incidenciaPostventa.id_caso_postventa}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/80 border border-emerald-100 px-3 py-2">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 block font-semibold">
                          Pedido Asociado
                        </span>
                        <span className="text-xs font-bold text-slate-900 font-mono">
                          #{payloadPostventa?.id_pedido ?? guiaSeleccionada.ot?.id_pedido ?? '-'}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/80 border border-emerald-100 px-3 py-2">
                        <span className="text-[10px] uppercase tracking-wider text-slate-500 block font-semibold">
                          Estado
                        </span>
                        <span className="text-xs font-bold text-emerald-700">
                          Confirmado
                        </span>
                      </div>
                    </div>

                    {payloadPostventa && (
                      <details className="text-emerald-900 pt-1">
                        <summary className="cursor-pointer font-semibold text-[11px] text-emerald-800 hover:text-emerald-950">
                          Ver detalle del envío (payload API)
                        </summary>
                        <pre className="mt-2 max-h-52 overflow-auto rounded-lg bg-white border border-emerald-100 p-2.5 text-[11px] text-slate-700 whitespace-pre-wrap font-mono">
                          {JSON.stringify(payloadPostventa, null, 2)}
                        </pre>
                        <button
                          type="button"
                          onClick={handleCopiarPayload}
                          className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white hover:bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900 transition-colors"
                        >
                          {jsonCopiado ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{jsonCopiado ? 'JSON copiado' : 'Copiar JSON'}</span>
                        </button>
                      </details>
                    )}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-xs space-y-3">
                    <div className="flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-[#e52521] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold text-red-950">Incidencia de entrega fallida</p>
                        <p className="text-[11px] text-red-800 mt-0.5">
                          Deriva esta entrega fallida al módulo de Postventa para registrar el caso y coordinar seguimiento con el cliente.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={handlePrepararDerivacion}
                      disabled={preparandoDerivacion}
                      className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-[#e52521] hover:bg-red-700 text-white font-bold shadow-sm transition-colors disabled:opacity-60"
                    >
                      {preparandoDerivacion ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Send className="w-3.5 h-3.5" />
                      )}
                      <span>{preparandoDerivacion ? 'Enviando a Postventa...' : 'Derivar incidencia a Postventa'}</span>
                    </button>
                    {errorDerivacion && (
                      <p className="text-red-900 bg-white/70 border border-red-200 rounded-lg px-2.5 py-1.5 font-medium">
                        {errorDerivacion}
                      </p>
                    )}
                  </div>
                )
              )}

              {/* LÍNEA DE TIEMPO VERTICAL (log_evento_tracking) */}
              <div>
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider flex items-center space-x-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#e52521]" />
                    <span>Línea de Tiempo y Bitácora</span>
                  </h4>
                  <span className="text-[10px] text-slate-400">
                    {guiaSeleccionada.eventos?.length || 0} eventos registrados
                  </span>
                </div>

                <div className="relative pl-6 space-y-4 before:absolute before:left-2.5 before:top-2 before:bottom-2 before:w-0.5 before:bg-slate-200">
                  {guiaSeleccionada.eventos && guiaSeleccionada.eventos.length > 0 ? (
                    guiaSeleccionada.eventos.map((ev, index) => {
                      const isLatest = index === (guiaSeleccionada.eventos?.length || 0) - 1;
                      const fechaFormat = new Date(ev.fecha_hora).toLocaleString('es-CL', {
                        day: '2-digit',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      });

                      return (
                        <div key={ev.id || index} className="relative group">
                          {/* Punto en la línea */}
                          <span
                            className={`absolute -left-6 top-1 w-3 h-3 rounded-full border-2 border-white ${
                              isLatest
                                ? 'bg-[#e52521] ring-4 ring-red-100'
                                : 'bg-slate-400'
                            }`}
                          ></span>

                          <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 text-xs">
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-bold text-slate-800">
                                {ev.estado}
                              </span>
                              <span className="text-[10px] text-slate-400 font-mono">
                                {fechaFormat}
                              </span>
                            </div>
                            <p className="text-slate-600 text-[11px] leading-relaxed">
                              {ev.observacion}
                            </p>
                            <div className="mt-1.5 pt-1 border-t border-slate-200/60 flex items-center justify-between text-[10px] text-slate-400">
                              <span>Responsable: <strong className="text-slate-600">{ev.usuario_responsable}</strong></span>
                              <span className="font-mono text-[9px] text-slate-400">#EV-{ev.id}</span>
                            </div>
                          </div>
                        </div>
                      );
                    })
                  ) : (
                    <p className="text-xs text-slate-400">No hay eventos registrados en bitácora.</p>
                  )}
                </div>
              </div>

              {/* ========================================================
                  CONFIRMACIÓN DE STOCK PENDIENTE CON INVENTARIO
                 ======================================================== */}
              {enEsperaStock && (
                <div className="pt-4 border-t border-slate-200">
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs space-y-2">
                    <div className="flex items-start space-x-2">
                      <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold">Inventario aún no confirma el egreso de stock</p>
                        <p className="text-amber-800 mt-0.5">
                          {ultimoEvento?.observacion ||
                            'La guía espera la confirmación de Inventario.'}
                        </p>
                        <p className="text-amber-800 mt-1">
                          Hasta que Inventario confirme no se registran eventos de transporte. Reintentar es seguro: Inventario no descuenta dos veces la misma guía.
                        </p>
                      </div>
                    </div>

                    {mensajeStock && (
                      <p className={`font-semibold ${mensajeStock.ok ? 'text-emerald-700' : 'text-red-700'}`}>
                        {mensajeStock.texto}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={handleReintentarStock}
                      disabled={reintentandoStock}
                      className="inline-flex items-center space-x-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white text-xs font-bold transition-all"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reintentandoStock ? 'animate-spin' : ''}`} />
                      <span>{reintentandoStock ? 'Consultando a Inventario...' : 'Reintentar confirmación de stock'}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* ========================================================
                  FORMULARIO DE ACTUALIZACIÓN DE EVENTOS (APPEND-ONLY)
                 ======================================================== */}
              {!enEsperaStock && (
              <div className="pt-4 border-t border-slate-200">
                <h4 className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-3 flex items-center space-x-1.5">
                  <PlusCircle className="w-3.5 h-3.5 text-blue-600" />
                  <span>Registrar nuevo evento en bitácora</span>
                </h4>

                {mensajeExitoEvento && (
                  <div className="mb-3 p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs flex items-center space-x-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span>{mensajeExitoEvento}</span>
                  </div>
                )}

                <form onSubmit={handleRegistrarEvento} className="space-y-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                      Nuevo Estado del Envío
                    </label>
                    <select
                      value={nuevoEstado}
                      onChange={(e) => setNuevoEstado(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs font-semibold text-slate-800 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none"
                    >
                      {estadosOpciones.map((op) => (
                        <option key={op} value={op}>
                          {op}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 uppercase mb-1">
                      Observaciones / Bitácora
                    </label>
                    <textarea
                      rows={2}
                      placeholder="Ingrese detalles del suceso (ej: Arribo a HUB regional, entregado a conserjería, reintento programado)..."
                      value={nuevaObservacion}
                      onChange={(e) => setNuevaObservacion(e.target.value)}
                      className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl text-xs text-slate-800 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none"
                    />
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[10px] text-slate-400">
                      Responsable: <strong className="text-slate-600">{user.nombre}</strong>
                    </span>

                    <button
                      type="submit"
                      disabled={guardandoEvento}
                      className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-[#e52521] hover:bg-red-700 text-white text-xs font-bold transition-all shadow-sm disabled:bg-slate-300 disabled:text-slate-500"
                    >
                      {guardandoEvento ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          <span>Guardando...</span>
                        </>
                      ) : (
                        <>
                          <Send className="w-3.5 h-3.5 text-white" />
                          <span>Registrar evento</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
              )}

            </div>
          </div>
        )}

      </div>
    </div>
  );
};
