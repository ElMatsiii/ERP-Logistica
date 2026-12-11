import React, { useState, useEffect } from 'react';
import {
  Package,
  Truck,
  AlertTriangle,
  CheckCircle,
  XCircle,
  Star,
  HelpCircle,
  Calculator,
  MapPin,
  Building2,
  Calendar,
  Layers,
  Sparkles,
  RefreshCw,
} from 'lucide-react';
import {
  OTPicking,
  Transportista,
  BultoInput,
  GuiaDespacho,
  ConfirmacionStock,
  ESTADOS_STOCK,
} from '../types';
import {
  fetchPedidosPendientes,
  fetchOtById,
  fetchTransportistas,
  cotizarEnvio,
  emitirGuiaDespacho,
  invalidarCache,
  leerCacheSync,
} from '../api/logisticaApi';
import { StatusBadge } from './StatusBadge';
import { ModalConfirmacion } from './ModalConfirmacion';

/** Misma fórmula de dominio que server/src/domain/cubicacion.ts para cotización instantánea (0 ms) */
function calcularTarifaLocalDesdeMatriz(
  pesoCobradoKg: number,
  comunaId: number,
  tarifas: Array<{
    comuna_id: number;
    peso_desde_kg: number;
    peso_hasta_kg: number;
    precio_base: number;
    precio_kg_adicional: number;
  }>
): number {
  const candidatas = tarifas
    .filter((t) => Number(t.comuna_id) === Number(comunaId) && Number(t.peso_desde_kg) <= pesoCobradoKg)
    .sort((a, b) => Number(b.peso_hasta_kg) - Number(a.peso_hasta_kg));

  const tarifa = candidatas[0];
  if (!tarifa) {
    if (pesoCobradoKg <= 2) return 4500;
    return 4500 + Math.ceil(pesoCobradoKg - 2) * 1100;
  }
  const hasta = Number(tarifa.peso_hasta_kg);
  const base = Number(tarifa.precio_base);
  const adicional = Number(tarifa.precio_kg_adicional);
  if (pesoCobradoKg <= hasta) return base;
  return Math.round(base + Math.ceil(pesoCobradoKg - hasta) * adicional);
}

interface EmisionGuiaProps {
  onGuiaEmitida: (guia: GuiaDespacho) => void;
  onGoToTracking: (numSeguimiento?: string) => void;
}

export const EmisionGuia: React.FC<EmisionGuiaProps> = ({
  onGuiaEmitida,
  onGoToTracking,
}) => {
  const otsIniciales = leerCacheSync<OTPicking[]>('pedidos_pendientes') ?? [];
  const transpIniciales = leerCacheSync<Transportista[]>('transportistas') ?? [];
  const otInicial =
    otsIniciales.find((o) => o.estado === 'CERRADO' && !(o.guias && o.guias.length > 0)) ||
    otsIniciales.find((o) => o.estado === 'CERRADO') ||
    otsIniciales[0] ||
    null;

  // Estados para datos maestros (inicializados desde caché si existe para evitar parpadeo)
  const [ots, setOts] = useState<OTPicking[]>(otsIniciales);
  const [transportistas, setTransportistas] = useState<Transportista[]>(transpIniciales);
  const [cargando, setCargando] = useState<boolean>(otsIniciales.length === 0 && transpIniciales.length === 0);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);

  // Estados del formulario
  const [otSeleccionadaId, setOtSeleccionadaId] = useState<string>(otInicial?.id ?? '');
  const [otActual, setOtActual] = useState<OTPicking | null>(otInicial);
  const [transportistaId, setTransportistaId] = useState<number>(transpIniciales[0]?.id ?? 1);
  const [servicioId, setServicioId] = useState<number>(transpIniciales[0]?.servicios?.[0]?.id ?? 1);

  // Dimensiones del bulto para cubicación interactiva
  const [dimensiones, setDimensiones] = useState<BultoInput>(() =>
    otInicial?.empaque_sugerido
      ? {
          largo_cm: otInicial.empaque_sugerido.largo_cm,
          alto_cm: otInicial.empaque_sugerido.alto_cm,
          ancho_cm: otInicial.empaque_sugerido.ancho_cm,
          peso_real_kg: otInicial.empaque_sugerido.peso_real_kg,
        }
      : {
          largo_cm: 50,
          alto_cm: 40,
          ancho_cm: 30,
          peso_real_kg: 5.0,
        }
  );

  // Estados de cálculo en tiempo real
  const [pesoVolumetrico, setPesoVolumetrico] = useState<number>(0);
  const [pesoCobrado, setPesoCobrado] = useState<number>(0);
  const [factorVolumetrico, setFactorVolumetrico] = useState<number>(5000);
  const [tarifaEstimada, setTarifaEstimada] = useState<number>(0);
  const [tieneCobertura, setTieneCobertura] = useState<boolean>(true);
  const [comunaDestino, setComunaDestino] = useState<string>('');
  const [cotizando, setCotizando] = useState<boolean>(false);

  // Estados de emisión
  const [emitirCargando, setEmitirCargando] = useState<boolean>(false);
  const [errorEmision, setErrorEmision] = useState<string | null>(null);
  const [guiaEmitidaReciente, setGuiaEmitidaReciente] = useState<GuiaDespacho | null>(null);
  const [stockReciente, setStockReciente] = useState<ConfirmacionStock | null>(null);
  const [modalAbierto, setModalAbierto] = useState<boolean>(false);

  // Cargar lista inicial de OTs (sincronizadas automáticamente desde Ventas) y Transportistas
  const cargarDatos = async (forzar?: boolean | unknown) => {
    const f = forzar === true;
    try {
      setCargando(true);
      setErrorCarga(null);
      const [listaOts, listaTransp] = await Promise.all([
        fetchPedidosPendientes(f),
        fetchTransportistas(f),
      ]);
      setOts(listaOts);
      setTransportistas(listaTransp);

      // Preseleccionar una OT disponible si no hay seleccionada o la actual ya no está pendiente
      const actualSiguePendiente = listaOts.some((o) => o.id === otSeleccionadaId);
      if (listaOts.length > 0 && (!otSeleccionadaId || !actualSiguePendiente)) {
        const otCerrada =
          listaOts.find((o) => o.estado === 'CERRADO' && !(o.guias && o.guias.length > 0)) ||
          listaOts.find((o) => o.estado === 'CERRADO') ||
          listaOts[0];
        setOtSeleccionadaId(otCerrada.id);
      } else if (listaOts.length === 0) {
        setOtSeleccionadaId('');
        setOtActual(null);
      }

      // Preseleccionar transportista
      if (listaTransp.length > 0) {
        setTransportistaId(listaTransp[0].id);
        if (listaTransp[0].servicios && listaTransp[0].servicios.length > 0) {
          setServicioId(listaTransp[0].servicios[0].id);
        }
      }
    } catch (err: any) {
      console.error(err);
      setErrorCarga(err.message || 'Error de conexión con el backend.');
    } finally {
      setCargando(false);
    }
  };

  useEffect(() => {
    cargarDatos();

    // Actualización silenciosa periódica para reflejar automáticamente nuevos pedidos pagados de Ventas
    const intervalo = setInterval(() => {
      fetchPedidosPendientes(true)
        .then((listaOts) => {
          setOts(listaOts);
          setOtSeleccionadaId((prev) => {
            if (listaOts.length === 0) return '';
            if (prev && listaOts.some((o) => o.id === prev)) return prev;
            const otCerrada =
              listaOts.find((o) => o.estado === 'CERRADO' && !(o.guias && o.guias.length > 0)) ||
              listaOts[0];
            return otCerrada.id;
          });
        })
        .catch(() => {
          // Silencioso en polling de fondo para no interrumpir la captura del formulario
        });
    }, 30_000);

    return () => clearInterval(intervalo);
  }, []);

  // Al cambiar la OT seleccionada, usar directamente la OT enriquecida ya cargada (0 ms, sin waterfall).
  // Solo se consulta GET /ots/:id si esa OT no trajera empaque_sugerido.
  useEffect(() => {
    if (!otSeleccionadaId) return;

    const otLocal = ots.find((o) => o.id === otSeleccionadaId);
    if (otLocal && otLocal.empaque_sugerido) {
      setOtActual(otLocal);
      setComunaDestino(otLocal.direccion?.comuna?.nombre || '');
      setDimensiones({
        largo_cm: otLocal.empaque_sugerido.largo_cm,
        alto_cm: otLocal.empaque_sugerido.alto_cm,
        ancho_cm: otLocal.empaque_sugerido.ancho_cm,
        peso_real_kg: otLocal.empaque_sugerido.peso_real_kg,
      });
      return;
    }

    let cancelado = false;
    const fetchDetalle = async () => {
      try {
        const otDetalle = await fetchOtById(otSeleccionadaId);
        if (cancelado) return;
        setOtActual(otDetalle);
        setComunaDestino(otDetalle.direccion?.comuna?.nombre || '');

        if (otDetalle.empaque_sugerido) {
          setDimensiones({
            largo_cm: otDetalle.empaque_sugerido.largo_cm,
            alto_cm: otDetalle.empaque_sugerido.alto_cm,
            ancho_cm: otDetalle.empaque_sugerido.ancho_cm,
            peso_real_kg: otDetalle.empaque_sugerido.peso_real_kg,
          });
        }
      } catch (err: any) {
        if (!cancelado) {
          console.error('Error al cargar detalle de OT:', err);
        }
      }
    };

    fetchDetalle();
    return () => {
      cancelado = true;
    };
  }, [otSeleccionadaId, ots]);

  // Actualizar factor volumétrico según el transportista seleccionado
  useEffect(() => {
    const t = transportistas.find((x) => x.id === transportistaId);
    if (t) {
      const factor = t.factor_volumetrico_default || 5000;
      setFactorVolumetrico(factor);

      // Si el servicio actual no pertenece al transportista seleccionado, cambiar al primero
      if (!t.servicios.some((s) => s.id === servicioId) && t.servicios.length > 0) {
        setServicioId(t.servicios[0].id);
      }
    }
  }, [transportistaId, transportistas]);

  // Cálculo instantáneo (0 ms) de Cubicación, Cobertura y Tarifa desde la matriz precargada del backend.
  // Al emitir la guía, el servidor vuelve a validar cobertura y tarifa de forma autoritativa.
  useEffect(() => {
    const largo = Number(dimensiones.largo_cm) || 0;
    const alto = Number(dimensiones.alto_cm) || 0;
    const ancho = Number(dimensiones.ancho_cm) || 0;
    const real = Number(dimensiones.peso_real_kg) || 0;

    const factor = factorVolumetrico > 0 ? factorVolumetrico : 5000;
    const vol = Number(((largo * alto * ancho) / factor).toFixed(2));
    const cobrado = Number(Math.max(real, vol).toFixed(2));

    setPesoVolumetrico(vol);
    setPesoCobrado(cobrado);

    if (!otSeleccionadaId || !transportistaId || !servicioId || largo <= 0 || alto <= 0 || ancho <= 0 || real <= 0) {
      setTarifaEstimada(0);
      setCotizando(false);
      return;
    }

    const transp = transportistas.find((t) => t.id === transportistaId);
    const srv = transp?.servicios.find((s) => s.id === servicioId);
    const comunaId = otActual?.direccion?.comuna_id;

    // Si el servicio trae su matriz de coberturas y tarifas desde GET /transportistas, evaluar en 0 ms
    if (srv && Array.isArray(srv.coberturas) && Array.isArray(srv.tarifas) && comunaId) {
      const cubre = srv.coberturas.some(
        (c) => Number(c.comuna_id) === Number(comunaId) && c.vigente
      );
      setTieneCobertura(cubre);
      setTarifaEstimada(cubre ? calcularTarifaLocalDesdeMatriz(cobrado, comunaId, srv.tarifas) : 4900);
      setCotizando(false);
      return;
    }

    // Respaldo remoto solo si aún no está cargada la matriz
    setCotizando(true);
    const timer = setTimeout(() => {
      cotizarEnvio({
        ot_id: otSeleccionadaId,
        transportista_id: transportistaId,
        servicio_id: servicioId,
        bultos: [dimensiones],
      })
        .then((res) => {
          setTieneCobertura(res.tiene_cobertura);
          setTarifaEstimada(res.costo_estimado);
        })
        .catch(() => {
          setTarifaEstimada(0);
        })
        .finally(() => {
          setCotizando(false);
        });
    }, 100);

    return () => {
      clearTimeout(timer);
    };
  }, [dimensiones, factorVolumetrico, otSeleccionadaId, otActual, transportistaId, servicioId, transportistas]);

  // Manejo de emisión de guía
  const handleEmitirGuia = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorEmision(null);

    // Validación en Frontend antes de enviar
    if (!otActual) {
      setErrorEmision('Seleccione una orden de trabajo.');
      return;
    }

    if (!otDespachable) {
      setErrorEmision('No se puede emitir guía: la OT debe estar CERRADO o PARCIAL.');
      return;
    }

    if (guiaExistente) {
      setErrorEmision(`La OT ${otActual.id} ya tiene la guía ${guiaExistente.id}. Un pedido se despacha en una sola guía.`);
      return;
    }

    if (
      dimensiones.largo_cm <= 0 ||
      dimensiones.alto_cm <= 0 ||
      dimensiones.ancho_cm <= 0 ||
      dimensiones.peso_real_kg <= 0
    ) {
      setErrorEmision('El peso real y las dimensiones deben ser estrictamente mayores a 0.');
      return;
    }

    if (!tieneCobertura) {
      setErrorEmision(
        'El servicio seleccionado no cuenta con cobertura vigente en la comuna de destino.'
      );
      return;
    }

    try {
      setEmitirCargando(true);
      const res = await emitirGuiaDespacho({
        ot_id: otActual.id,
        transportista_id: transportistaId,
        servicio_id: servicioId,
        bultos: [dimensiones],
      });

      setGuiaEmitidaReciente(res.guia);
      setStockReciente(res.inventario ?? null);
      setModalAbierto(true);
      onGuiaEmitida(res.guia);

      // Recargar lista de OTs para reflejar cualquier cambio
      cargarDatos(true);
    } catch (err: any) {
      console.error('Error al emitir guía:', err);
      setErrorEmision(err.message || 'Error transaccional al emitir guía.');
    } finally {
      setEmitirCargando(false);
    }
  };

  const transportistaSeleccionado = transportistas.find((t) => t.id === transportistaId);
  const serviciosDisponibles = transportistaSeleccionado ? transportistaSeleccionado.servicios : [];
  const servicioSeleccionado = serviciosDisponibles.find((s) => s.id === servicioId);

  // CERRADO: todo recolectado. PARCIAL: se despacha lo recolectado e Inventario libera el resto.
  const otEsParcial = otActual?.estado === 'PARCIAL';
  const otDespachable = otActual?.estado === 'CERRADO' || otEsParcial;
  // Un pedido se despacha en una sola guía
  const guiaExistente = otActual?.guias && otActual.guias.length > 0 ? otActual.guias[0] : null;
  const puedeEmitir = otDespachable && !guiaExistente;
  const pesoMayorEsVolumetrico = pesoVolumetrico > dimensiones.peso_real_kg;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-8 animate-in fade-in duration-300">
      
      {/* Encabezado del Formulario */}
      <div className="mb-8 flex flex-col md:flex-row md:items-center md:justify-between pb-6 border-b border-slate-200 gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <span className="w-3 h-3 bg-[#e52521] rounded-full inline-block"></span>
            <span className="text-xs font-bold uppercase tracking-wider text-[#e52521]">
              Módulo Operativo
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 tracking-tight mt-1">
            Emisión de Guía de Despacho
          </h1>
        </div>

        <button
          type="button"
          onClick={() => {
            invalidarCache();
            cargarDatos(true);
          }}
          disabled={cargando}
          className="inline-flex items-center space-x-2 px-3 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 shadow-sm transition-all self-start md:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${cargando ? 'animate-spin' : ''}`} />
          <span>Actualizar Datos</span>
        </button>
      </div>

      {errorCarga && (
        <div className="mb-6 p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-sm flex items-start space-x-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Aviso del servidor</p>
            <p>{errorCarga}</p>
          </div>
        </div>
      )}

      <form onSubmit={handleEmitirGuia} className="space-y-8">
        
        {/* ========================================================
            SECCIÓN 1: SELECCIÓN DE PEDIDO Y CLIENTE
           ======================================================== */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200/80 p-6">
          <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-6">
            <div className="flex items-center space-x-2">
              <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
                1
              </span>
              <h2 className="text-base font-bold text-slate-900">
                Orden de Trabajo de Picking y Cliente
              </h2>
            </div>

            {otActual && <StatusBadge status={otActual.estado} type="ot" />}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Selector de OT */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                Seleccionar Orden de Trabajo (OT)
              </label>
              <select
                value={otSeleccionadaId}
                onChange={(e) => setOtSeleccionadaId(e.target.value)}
                disabled={ots.length === 0}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#e52521] focus:border-transparent transition-all shadow-sm disabled:opacity-60"
              >
                {ots.length === 0 ? (
                  <option value="">No hay pedidos pagados pendientes de despacho</option>
                ) : (
                  ots.map((ot) => (
                    <option key={ot.id} value={ot.id}>
                      {ot.id} — Pedido {ot.id_pedido} ({ot.estado}) - {ot.cliente_nombre || 'Cliente'}
                    </option>
                  ))
                )}
              </select>
            </div>

            {/* Datos del Cliente y Pedido */}
            <div className="lg:col-span-2 bg-slate-50/70 rounded-xl p-4 border border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <span className="text-xs text-slate-400 block font-medium">Cliente Titular</span>
                <p className="text-sm font-bold text-slate-900 mt-0.5">
                  {otActual?.cliente_nombre || otActual?.direccion?.cliente_nombre || 'No especificado'}
                </p>
                <span className="text-xs text-slate-500 font-mono">
                  RUT: {otActual?.cliente_rut || otActual?.direccion?.cliente_rut || '17.291.844-3'}
                </span>
              </div>

              <div>
                <span className="text-xs text-slate-400 block font-medium">Dirección de Destino</span>
                <p className="text-sm font-semibold text-slate-800 mt-0.5 flex items-center space-x-1">
                  <MapPin className="w-3.5 h-3.5 text-red-500 inline flex-shrink-0" />
                  <span>
                    {otActual?.direccion?.calle}
                    {otActual?.direccion?.numero && otActual.direccion.numero !== 'S/N'
                      ? ` #${otActual.direccion.numero}`
                      : ''}
                  </span>
                </p>
                <span className="text-xs text-slate-600">
                  {otActual?.direccion?.depto ? `${otActual.direccion.depto}, ` : ''}
                  {otActual?.direccion?.comuna?.nombre} ({otActual?.direccion?.comuna?.region?.nombre})
                </span>
              </div>

              <div>
                <span className="text-xs text-slate-400 block font-medium">Operador de Picking</span>
                <p className="text-sm font-semibold text-slate-800 mt-0.5">
                  {otActual?.nombre_operador || 'Operador Asignado'}
                </p>
                <span className="text-xs text-slate-400">
                  Creada: {otActual?.fecha_creacion ? new Date(otActual.fecha_creacion).toLocaleDateString('es-CL') : 'Hoy'}
                </span>
              </div>
            </div>
          </div>

          {/* ALERTA DE BLOQUEO SI LA OT NO ESTÁ CERRADA NI PARCIAL (Regla de negocio estricta) */}
          {otActual && !otDespachable && (
            <div className="mt-5 p-4 rounded-xl bg-amber-50 border-2 border-amber-300 text-amber-900 flex items-start space-x-3.5 animate-in slide-in-from-top-2">
              <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-bold">
                  Bloqueo de Regla de Negocio: La OT {otActual.id} se encuentra en estado "{otActual.estado}"
                </p>
                <p className="text-xs text-amber-800 mt-1">
                  Solo las órdenes en estado <span className="font-bold underline">CERRADO</span> (recolección al 100%) o <span className="font-bold underline">PARCIAL</span> (se despacha lo recolectado) pueden emitir guía de despacho.
                  El botón de emisión permanecerá deshabilitado.
                </p>
              </div>
            </div>
          )}

          {/* UN PEDIDO, UNA GUÍA */}
          {otActual && otDespachable && guiaExistente && (
            <div className="mt-5 p-4 rounded-xl bg-amber-50 border-2 border-amber-300 text-amber-900 flex items-start space-x-3.5 animate-in slide-in-from-top-2">
              <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-bold">
                  La OT {otActual.id} ya tiene la guía {guiaExistente.id} ({guiaExistente.estado_actual})
                </p>
                <p className="text-xs text-amber-800 mt-1">
                  Un pedido se despacha en una sola guía.
                  {ESTADOS_STOCK.includes(guiaExistente.estado_actual) &&
                    ' Esa guía espera la confirmación de Inventario: reintente desde la Consola de Tracking.'}
                </p>
              </div>
            </div>
          )}

          {/* OT PARCIAL: se despacha solo lo recolectado */}
          {otActual && otEsParcial && !guiaExistente && (
            <div className="mt-5 p-4 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 flex items-start space-x-3.5">
              <AlertTriangle className="w-5 h-5 text-blue-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm">
                <p className="font-bold">Despacho parcial</p>
                <p className="text-xs text-blue-800 mt-1">
                  Se despachan solo las unidades recolectadas. Inventario libera el resto de la reserva del pedido.
                </p>
              </div>
            </div>
          )}

          {/* Empaque estimado: Inventario no entregó peso o medidas de algún producto */}
          {otActual?.fichas_inventario && !otActual.fichas_inventario.completas && (
            <div className="mt-5 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start space-x-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">El empaque sugerido es estimado: mida y pese la caja antes de emitir.</p>
                <p className="mt-0.5">
                  {otActual.fichas_inventario.error
                    ? `Inventario no respondió (${otActual.fichas_inventario.error}).`
                    : `Inventario no tiene peso ni medidas de: ${otActual.fichas_inventario.faltantes
                        .map((id) => `#${id}`)
                        .join(', ')}.`}
                </p>
              </div>
            </div>
          )}

          {/* Lista de sets LEGO incluidos en la OT */}
          {otActual?.detalles && otActual.detalles.length > 0 && (
            <div className="mt-5 pt-4 border-t border-slate-100">
              <span className="text-xs font-bold text-slate-700 uppercase tracking-wider block mb-2">
                Sets LEGO en la orden:
              </span>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {otActual.detalles.map((prod) => (
                  <div
                    key={prod.id}
                    className="flex items-center space-x-2.5 p-2 rounded-lg bg-white border border-slate-200 text-xs shadow-2xs"
                  >
                    <div className="w-7 h-7 rounded bg-[#ffcf00]/30 border border-[#ffcf00] flex items-center justify-center font-bold text-amber-800 flex-shrink-0">
                      <svg
                        className="w-4 h-4 text-amber-800"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <rect x="3" y="8" width="18" height="12" rx="2" />
                        <path d="M7 8V6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2" />
                        <path d="M13 8V6a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v2" />
                      </svg>
                    </div>
                    <div className="truncate flex-1">
                      <p className="font-bold text-slate-800 truncate">{prod.nombre_producto}</p>
                      <span className="text-[10px] text-slate-400 font-mono">
                        SKU: {prod.sku} | Cant: {prod.cant_solicitada}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ========================================================
            SECCIÓN 2: DETALLE DEL BULTO Y CUBICACIÓN INTERACTIVA
           ======================================================== */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200/80 p-6">
          <div className="flex items-center space-x-2 pb-4 border-b border-slate-100 mb-6">
            <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
              2
            </span>
            <h2 className="text-base font-bold text-slate-900">
              Detalle del Bulto y Cubicación en Tiempo Real
            </h2>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            
            {/* Inputs interactivos */}
            <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Largo (cm)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={dimensiones.largo_cm}
                    onChange={(e) =>
                      setDimensiones({ ...dimensiones, largo_cm: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
                  />
                  <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-semibold">cm</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Alto (cm)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={dimensiones.alto_cm}
                    onChange={(e) =>
                      setDimensiones({ ...dimensiones, alto_cm: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
                  />
                  <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-semibold">cm</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Ancho (cm)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.1"
                    min="1"
                    value={dimensiones.ancho_cm}
                    onChange={(e) =>
                      setDimensiones({ ...dimensiones, ancho_cm: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
                  />
                  <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-semibold">cm</span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  Peso Real (kg)
                </label>
                <div className="relative">
                  <input
                    type="number"
                    step="0.05"
                    min="0.1"
                    value={dimensiones.peso_real_kg}
                    onChange={(e) =>
                      setDimensiones({ ...dimensiones, peso_real_kg: parseFloat(e.target.value) || 0 })
                    }
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3 py-2.5 text-sm font-bold text-slate-900 focus:bg-white focus:ring-2 focus:ring-[#e52521] focus:outline-none transition-all"
                  />
                  <span className="absolute right-3 top-2.5 text-xs text-slate-400 font-semibold">kg</span>
                </div>
              </div>
            </div>

            {/* Consola de Resultados de Cubicación en Vivo */}
            <div className="lg:col-span-5 bg-slate-50 rounded-xl p-5 border border-slate-200 shadow-sm relative">
              <div className="flex items-center justify-between mb-3.5">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-1.5">
                  <Calculator className="w-4 h-4 text-[#e52521]" />
                  <span>Cálculo de Tarifación</span>
                </span>
                <span className="text-[10px] font-semibold bg-white text-slate-500 border border-slate-200 px-2 py-0.5 rounded-full">
                  Factor: 1/{factorVolumetrico}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-3 mb-4">
                <div
                  className={`p-3.5 rounded-xl border transition-all ${
                    !pesoMayorEsVolumetrico
                      ? 'bg-white border-2 border-emerald-500 shadow-xs'
                      : 'bg-white/70 border-slate-200 text-slate-600'
                  }`}
                >
                  <span className="text-[11px] text-slate-500 block font-medium">Peso Real</span>
                  <p className="text-xl font-black font-mono text-slate-900 mt-0.5">
                    {dimensiones.peso_real_kg} <span className="text-xs font-medium text-slate-400">kg</span>
                  </p>
                  {!pesoMayorEsVolumetrico ? (
                    <span className="text-[10px] text-emerald-700 font-bold flex items-center mt-1 bg-emerald-50 px-1.5 py-0.5 rounded w-fit border border-emerald-200/60">
                      <Star className="w-3 h-3 mr-1 fill-emerald-600 text-emerald-600" />
                      <span>Mayor (Cobrado)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400 block mt-1">No facturable</span>
                  )}
                </div>

                <div
                  className={`p-3.5 rounded-xl border transition-all ${
                    pesoMayorEsVolumetrico
                      ? 'bg-white border-2 border-[#e52521] shadow-xs'
                      : 'bg-white/70 border-slate-200 text-slate-600'
                  }`}
                >
                  <span className="text-[11px] text-slate-500 block font-medium">Peso Volumétrico</span>
                  <p className="text-xl font-black font-mono text-slate-900 mt-0.5">
                    {pesoVolumetrico} <span className="text-xs font-medium text-slate-400">kg</span>
                  </p>
                  {pesoMayorEsVolumetrico ? (
                    <span className="text-[10px] text-[#e52521] font-bold flex items-center mt-1 bg-red-50 px-1.5 py-0.5 rounded w-fit border border-red-200/60">
                      <Star className="w-3 h-3 mr-1 fill-[#e52521] text-[#e52521]" />
                      <span>Mayor (Cobrado)</span>
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400 block mt-1">No facturable</span>
                  )}
                </div>
              </div>

              {/* Peso final a facturar */}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between">
                <div>
                  <span className="text-xs font-bold text-slate-700 block">
                    Peso a Cobrar (Facturable)
                  </span>
                  <span className="text-[10px] text-slate-500">
                    {pesoMayorEsVolumetrico ? 'Rige peso volumétrico' : 'Rige peso real'}
                  </span>
                </div>
                <div className="text-right">
                  <span className="text-2xl font-black font-mono text-[#e52521]">
                    {pesoCobrado} <span className="text-sm font-bold text-slate-600">kg</span>
                  </span>
                </div>
              </div>
            </div>

          </div>
        </div>

        {/* ========================================================
            SECCIÓN 3: TRANSPORTE Y COTIZACIÓN ESTIMADA
           ======================================================== */}
        <div className="bg-white rounded-2xl shadow-sm border border-slate-200/80 p-6">
          <div className="flex items-center space-x-2 pb-4 border-b border-slate-100 mb-6">
            <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
              3
            </span>
            <h2 className="text-base font-bold text-slate-900">
              Selección de Transportista y Verificación de Cobertura
            </h2>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {/* Selector de Transportista */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                Transportista
              </label>
              <select
                value={transportistaId}
                onChange={(e) => setTransportistaId(parseInt(e.target.value))}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#e52521] transition-all shadow-sm"
              >
                {transportistas.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.nombre} (Factor: {t.factor_volumetrico_default})
                  </option>
                ))}
              </select>
            </div>

            {/* Selector de Servicio */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-2">
                Tipo de Servicio
              </label>
              <select
                value={servicioId}
                onChange={(e) => setServicioId(parseInt(e.target.value))}
                className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-sm font-semibold text-slate-800 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#e52521] transition-all shadow-sm"
              >
                {serviciosDisponibles.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.nombre} ({s.dias_transito_comprometidos}d de tránsito)
                  </option>
                ))}
              </select>
            </div>

            {/* Preview de Tarifa y Cobertura */}
            <div className="bg-slate-50 rounded-xl p-4 border border-slate-200 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-slate-400 block font-medium">Estado de Cobertura</span>
                  {cotizando && (
                    <span className="text-[10px] text-slate-400 font-medium flex items-center">
                      <RefreshCw className="w-2.5 h-2.5 animate-spin mr-1" />
                      Verificando...
                    </span>
                  )}
                </div>
                <div className="flex items-center space-x-2 mt-1">
                  {tieneCobertura ? (
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-emerald-100 text-emerald-800">
                      <CheckCircle className="w-3.5 h-3.5 mr-1.5 flex-shrink-0" />
                      <span>Cobertura Vigente en {comunaDestino || 'Comuna'}</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-800">
                      <XCircle className="w-3.5 h-3.5 mr-1.5 flex-shrink-0" />
                      <span>Sin Cobertura en {comunaDestino || 'Comuna'}</span>
                    </span>
                  )}
                </div>
              </div>

              <div className="mt-3 pt-2 border-t border-slate-200/80 flex items-center justify-between">
                <span className="text-xs text-slate-500 font-medium">Tarifa estimada:</span>
                <span className="text-lg font-extrabold text-slate-900 font-mono">
                  ${tarifaEstimada.toLocaleString('es-CL')} CLP
                </span>
              </div>
            </div>
          </div>

          {/* Preview del N° de Guía generado dinámicamente */}
          <div className="mt-5 p-3.5 bg-slate-100/70 border border-dashed border-slate-300 rounded-xl flex items-center justify-between text-xs">
            <span className="text-slate-600 font-medium flex items-center space-x-2">
              <Truck className="w-4 h-4 text-slate-500" />
              <span>
                Prefijo sugerido para seguimiento: <strong className="text-slate-900 font-mono">{transportistaSeleccionado?.nombre.toUpperCase().includes('CHILE') ? 'CHX-2026-XXXXXX' : 'STK-2026-XXXXXX'}</strong>
              </span>
            </span>
            <span className="text-slate-400 font-mono">Formato único ERP LesGo</span>
          </div>

          {/* ERROR DE VALIDACIÓN O EMISIÓN */}
          {errorEmision && (
            <div className="mt-5 p-4 rounded-xl bg-red-50 border-2 border-red-300 text-red-900 text-sm flex items-start space-x-3 animate-in shake">
              <AlertTriangle className="w-5 h-5 text-red-600 flex-shrink-0 mt-0.5" />
              <div>
                <p className="font-bold">No fue posible emitir la guía de despacho</p>
                <p className="text-xs text-red-800 mt-0.5">{errorEmision}</p>
              </div>
            </div>
          )}

          {/* BOTÓN PRINCIPAL DE EMISIÓN */}
          <div className="flex justify-end mt-5">
            <button
              type="submit"
              disabled={!puedeEmitir || !tieneCobertura || emitirCargando}
              className={`w-full sm:w-auto px-8 py-3.5 rounded-xl font-bold text-sm shadow-md transition-all flex items-center justify-center space-x-2 ${
                !puedeEmitir || !tieneCobertura || emitirCargando
                  ? 'bg-slate-300 text-slate-500 cursor-not-allowed shadow-none'
                  : 'bg-[#e52521] hover:bg-[#b91c1c] text-white hover:shadow-lg active:scale-95'
              }`}
            >
              {emitirCargando ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>Procesando Transacción...</span>
                </>
              ) : (
                <>
                  <CheckCircle className="w-4 h-4" />
                  <span>Emitir guía y confirmar egreso con Inventario</span>
                </>
              )}
            </button>
          </div>
        </div>

      </form>

      {/* Modal de confirmación al emitir exitosamente */}
      <ModalConfirmacion
        isOpen={modalAbierto}
        guia={guiaEmitidaReciente}
        inventario={stockReciente}
        onClose={() => setModalAbierto(false)}
        onGoToTracking={onGoToTracking}
      />
    </div>
  );
};
