import React, { useState, useEffect } from 'react';
import {
  Inbox,
  CheckCircle,
  AlertTriangle,
  XCircle,
  Package,
  Layers,
  Building2,
  Calendar,
  UserCheck,
  ClipboardList,
  Sparkles,
  RefreshCw,
  Clock,
  ArrowDownLeft,
} from 'lucide-react';
import {
  OrdenCompra,
  DetalleOrdenCompra,
  RecepcionRegistro,
  LineaRecepcionPayload,
  Empleado,
  Bodega,
} from '../types';
import { useAuth } from '../context/AuthContext';
import {
  fetchComprasPendientes,
  fetchCompraById,
  registrarRecepcionMuelle,
  fetchHistorialRecepciones,
  fetchReceptores,
  fetchBodegas,
  invalidarCache,
  leerCacheSync,
} from '../api/logisticaApi';

// Estados de OC que Logística puede recibir. Compras solo expone estos dos en sus vistas;
// el resto (BORRADOR, COMPLETADA, CANCELADA) no llega a esta pantalla.
const ESTADOS_OC_RECEPCIONABLES = ['EMITIDA', 'CON_PROBLEMAS'];

// La OC sigue en la vista hasta que Compras sincroniza (cada 5 minutos) y la pasa a COMPLETADA
const MENSAJE_TODO_RECIBIDO =
  'Se recibió todo lo pedido. Compras cerrará la OC en su próxima sincronización.';

type ConteoLinea = { recibida: number; danada: number; motivo: string; bodega: number | null };

// Lo que falta recibir del producto, según la vista de Compras (L4 de docs/integracion-compras.md):
// pendiente = pedida − Σ(recibida − dañada) de las recepciones anteriores, mínimo 0.
// Es el tope de esta entrega: el servidor valida contra este mismo valor.
const pendienteDe = (d: DetalleOrdenCompra): number => Math.max(0, Number(d.cantidad_pendiente) || 0);

// Número de OC que trae la guía del proveedor (OC-2026-00014). Si faltara, se usa el id.
const etiquetaOc = (oc: Pick<OrdenCompra, 'id_oc' | 'folio'>): string => oc.folio || `OC-${oc.id_oc}`;

// Día sin hora (YYYY-MM-DD) a DD-MM-AAAA. No pasa por Date: así no se corre al día anterior por
// la zona horaria del navegador. Si el texto no tiene esa forma, se muestra tal cual.
const formatearDia = (dia: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : dia;
};

export const RecepcionMuelle: React.FC = () => {
  const comprasIniciales = leerCacheSync<OrdenCompra[]>('compras_pendientes') ?? [];
  const historialInicial = leerCacheSync<RecepcionRegistro[]>('historial_recepciones') ?? [];
  const empleadosIniciales = leerCacheSync<Empleado[]>('receptores') ?? [];
  const bodegasIniciales = leerCacheSync<Bodega[]>('bodegas') ?? [];
  const primeraOcInicial =
    comprasIniciales.find((c) => ESTADOS_OC_RECEPCIONABLES.includes(c.estado)) || comprasIniciales[0] || null;

  // Estados para datos (inicializados desde caché si ya fueron precargados)
  const [compras, setCompras] = useState<OrdenCompra[]>(comprasIniciales);
  const [historial, setHistorial] = useState<RecepcionRegistro[]>(historialInicial);
  const [cargando, setCargando] = useState<boolean>(comprasIniciales.length === 0 && historialInicial.length === 0);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);

  // OC seleccionada
  const [ocSeleccionadaId, setOcSeleccionadaId] = useState<number | null>(primeraOcInicial?.id_oc ?? null);
  const [ocActual, setOcActual] = useState<OrdenCompra | null>(primeraOcInicial);

  // Formulario de recepción por línea
  const [conteoLineas, setConteoLineas] = useState<Record<number, ConteoLinea>>({});
  const [muelleAsignado, setMuelleAsignado] = useState<string>('Andén 1 (Muelle Central)');
  const [guiaProveedor, setGuiaProveedor] = useState<string>('');
  const [observacionGeneral, setObservacionGeneral] = useState<string>('');

  const { user } = useAuth();

  // Receptor (RRHH: LOG_RECEPCION o LOG_COORDINADOR) y bodegas de ingreso (Inventario)
  const [empleados, setEmpleados] = useState<Empleado[]>(empleadosIniciales);
  const [errorReceptores, setErrorReceptores] = useState<string | null>(null);
  const [receptorId, setReceptorId] = useState<number | null>(null);
  const [bodegas, setBodegas] = useState<Bodega[]>(bodegasIniciales);
  const [errorBodegas, setErrorBodegas] = useState<string | null>(null);
  const receptor = empleados.find((e) => e.id_empleado === receptorId) || null;

  // Preseleccionar al usuario de la sesión si puede ser receptor. Si no está en la lista, no se elige
  // a nadie por defecto: el receptor debe seleccionarse a mano (evita registrar a otra persona sin querer).
  useEffect(() => {
    if (empleados.length > 0 && receptorId === null) {
      const match = empleados.find((e) => e.id_empleado === user.id_empleado);
      if (match) setReceptorId(match.id_empleado);
    }
  }, [user, empleados]);

  // Estados de confirmación y vista
  const [registrando, setRegistrando] = useState<boolean>(false);
  const [errorRecepcion, setErrorRecepcion] = useState<string | null>(null);
  const [exitoRecepcion, setExitoRecepcion] = useState<any | null>(null);
  const [vistaActiva, setVistaActiva] = useState<'formulario' | 'historial'>('formulario');

  // Cargar órdenes de compra y el historial
  const cargarDatos = async (forzar?: boolean | unknown) => {
    const f = forzar === true;
    try {
      setCargando(true);
      setErrorCarga(null);
      const [listaCompras, listaHistorial] = await Promise.all([
        fetchComprasPendientes(f),
        fetchHistorialRecepciones(f),
      ]);
      setCompras(listaCompras);
      setHistorial(listaHistorial);

      // Preseleccionar la primera OC si no hay ninguna
      if (listaCompras.length > 0 && ocSeleccionadaId === null) {
        const primeraOc =
          listaCompras.find((c) => ESTADOS_OC_RECEPCIONABLES.includes(c.estado)) || listaCompras[0];
        setOcSeleccionadaId(primeraOc.id_oc);
      }
    } catch (err: any) {
      console.error('Error al cargar datos de muelle:', err);
      setErrorCarga(err.message || 'Error al conectar con el servidor.');
    } finally {
      setCargando(false);
    }
  };

  // Empleados y bodegas se cargan en paralelo: si Inventario no responde, el resto de la pantalla funciona igual
  const cargarAuxiliares = async (forzar?: boolean | unknown) => {
    const f = forzar === true;
    const [resReceptores, resBodegas] = await Promise.allSettled([
      fetchReceptores(f),
      fetchBodegas(f),
    ]);
    if (resReceptores.status === 'fulfilled') {
      setEmpleados(resReceptores.value);
      setErrorReceptores(null);
    } else {
      setErrorReceptores(resReceptores.reason?.message || 'No se pudieron cargar los receptores de RRHH.');
    }
    if (resBodegas.status === 'fulfilled') {
      setBodegas(resBodegas.value);
      setErrorBodegas(null);
    } else {
      setErrorBodegas(resBodegas.reason?.message || 'No se pudieron cargar las bodegas de Inventario.');
    }
  };

  useEffect(() => {
    cargarDatos();
    cargarAuxiliares();
  }, []);

  // Al cambiar la OC seleccionada, inicializar el conteo sugerido
  useEffect(() => {
    if (!ocSeleccionadaId) return;

    const oc = compras.find((c) => c.id_oc === ocSeleccionadaId);
    if (oc) {
      setOcActual(oc);
      // Inicializar el conteo de cada línea
      const inicial: Record<number, ConteoLinea> = {};
      oc.detalles.forEach((d) => {
        inicial[d.id_producto] = {
          recibida: pendienteDe(d), // Por defecto propone recibir conforme todo lo que falta
          danada: 0,
          motivo: '',
          bodega: bodegas[0]?.id_bodega ?? null, // Por defecto, la primera bodega de Inventario
        };
      });
      setConteoLineas(inicial);
      setErrorRecepcion(null);
      // El aviso de recepción confirmada no se borra aquí: este efecto también corre cuando
      // cargarDatos trae la lista nueva después de confirmar. Se cierra a mano o al elegir otra OC.
    }
  }, [ocSeleccionadaId, compras, bodegas]);

  // Actualizar conteo de una línea
  const handleCambioConteo = (id_producto: number, campo: keyof ConteoLinea, valor: any) => {
    setConteoLineas((prev) => {
      const actual = prev[id_producto] || { recibida: 0, danada: 0, motivo: '', bodega: null };
      return {
        ...prev,
        [id_producto]: {
          ...actual,
          [campo]: valor,
        },
      };
    });
    setErrorRecepcion(null);
  };

  // Botón rápido para marcar como recibido sin daños todo lo pendiente de la línea
  const handleRecibirTodo = (id_producto: number, cantidadPendiente: number) => {
    setConteoLineas((prev) => ({
      ...prev,
      [id_producto]: {
        recibida: cantidadPendiente,
        danada: 0,
        motivo: '',
        bodega: prev[id_producto]?.bodega ?? bodegas[0]?.id_bodega ?? null,
      },
    }));
  };

  // Productos que todavía admiten recepción. Los de pendiente 0 ya llegaron completos: no se
  // cuentan, no se validan y no se envían.
  const detallesPendientes = (ocActual?.detalles ?? []).filter((d) => pendienteDe(d) > 0);
  const todoRecibido = !!ocActual && (ocActual.detalles?.length ?? 0) > 0 && detallesPendientes.length === 0;

  // Totales calculados en tiempo real
  let totalPendiente = 0;
  let totalRecibido = 0;
  let totalDanado = 0;
  let tieneErroresValidacion = false;
  let mensajeErrorValidacion = '';

  detallesPendientes.forEach((d) => {
    const pendiente = pendienteDe(d);
    const c = conteoLineas[d.id_producto] || { recibida: 0, danada: 0, motivo: '', bodega: null };
    totalPendiente += pendiente;
    totalRecibido += Number(c.recibida) || 0;
    totalDanado += Number(c.danada) || 0;

    if (Number(c.recibida) < 0 || Number(c.danada) < 0) {
      tieneErroresValidacion = true;
      mensajeErrorValidacion = 'Las cantidades no pueden ser valores negativos.';
    } else if (Number(c.danada) > Number(c.recibida)) {
      tieneErroresValidacion = true;
      mensajeErrorValidacion = `En el set #${d.id_producto}, las unidades dañadas (${c.danada}) no pueden superar a las recibidas (${c.recibida}).`;
    } else if (Number(c.recibida) > pendiente) {
      tieneErroresValidacion = true;
      mensajeErrorValidacion = `En el set #${d.id_producto}, la cantidad recibida (${c.recibida}) supera lo pendiente de la OC (${pendiente}).`;
    } else if (Number(c.recibida) - Number(c.danada) > 0 && !c.bodega) {
      tieneErroresValidacion = true;
      mensajeErrorValidacion = `Seleccione la bodega de ingreso del set #${d.id_producto}.`;
    }
  });

  const totalAptoInventario = Math.max(0, totalRecibido - totalDanado);
  const esConforme100 = totalRecibido === totalPendiente && totalDanado === 0;

  // Ejecutar confirmación de recepción en muelle
  const handleConfirmarRecepcion = async () => {
    if (!ocActual) return;

    if (todoRecibido) {
      setErrorRecepcion(MENSAJE_TODO_RECIBIDO);
      return;
    }

    if (totalRecibido <= 0) {
      setErrorRecepcion('Debe registrar al menos una unidad recibida para confirmar la recepción.');
      return;
    }

    if (tieneErroresValidacion) {
      setErrorRecepcion(mensajeErrorValidacion);
      return;
    }

    if (!receptorId) {
      setErrorRecepcion('Seleccione el operador receptor en muelle.');
      return;
    }

    if (!guiaProveedor.trim()) {
      setErrorRecepcion('Ingrese el N° de guía de despacho del proveedor.');
      return;
    }

    try {
      setRegistrando(true);
      setErrorRecepcion(null);

      // Solo productos con pendiente. cantidad_esperada la exige el tipo, pero el servidor la
      // ignora y valida contra el pendiente de la vista de Compras; se envía el pendiente.
      const lineasPayload: LineaRecepcionPayload[] = detallesPendientes.map((d) => {
        const c = conteoLineas[d.id_producto] || { recibida: 0, danada: 0, motivo: '', bodega: null };
        return {
          id_producto: d.id_producto,
          id_bodega: c.bodega,
          cantidad_esperada: pendienteDe(d),
          cantidad_recibida: Number(c.recibida) || 0,
          cantidad_danada: Number(c.danada) || 0,
          motivo_dano: c.motivo || null,
        };
      });

      const respuesta = await registrarRecepcionMuelle({
        id_oc: ocActual.id_oc,
        id_empleado_receptor: receptorId,
        nro_guia_proveedor: guiaProveedor.trim().toUpperCase(),
        observacion: observacionGeneral.trim() || `Recepción en ${muelleAsignado}`,
        lineas: lineasPayload,
      });

      setExitoRecepcion(respuesta);
      setGuiaProveedor('');
      // Recargar datos para actualizar historial y estados de OCs
      await cargarDatos();
    } catch (err: any) {
      console.error('Error al registrar recepción:', err);
      setErrorRecepcion(err.message || 'Error transaccional al registrar la recepción en muelle.');
    } finally {
      setRegistrando(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
      {/* Banner Principal LEGO */}
      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden mb-8">
        <div className="bg-[#e52521] p-6 text-white flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl font-black tracking-tight text-white flex items-center">
              Recepción de Mercadería en Muelle de Descarga
            </h1>
            <p className="text-red-100 text-sm mt-1 max-w-2xl leading-relaxed">
              Contrasta físicamente los sets LEGO arribados contra la Orden de Compra (OC). Clasifica cajas dañadas e registra en Inventario el <strong className="text-white">INGRESO</strong> de las unidades aptas, en la bodega indicada por línea.
            </p>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => setVistaActiva('formulario')}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-all flex items-center space-x-1.5 ${
                vistaActiva === 'formulario'
                  ? 'bg-white text-[#e52521] shadow-md'
                  : 'bg-red-700 text-white hover:bg-red-800 border border-red-500/40'
              }`}
            >
              <ClipboardList className="w-4 h-4" />
              <span>Registrar Descarga</span>
            </button>
            <button
              onClick={() => setVistaActiva('historial')}
              className={`px-4 py-2 rounded-lg text-sm font-bold transition-all flex items-center space-x-1.5 ${
                vistaActiva === 'historial'
                  ? 'bg-white text-[#e52521] shadow-md'
                  : 'bg-red-700 text-white hover:bg-red-800 border border-red-500/40'
              }`}
            >
              <Clock className="w-4 h-4" />
              <span>Historial ({historial.length})</span>
            </button>
            <button
              onClick={() => {
                invalidarCache('compras');
                invalidarCache('historial');
                cargarDatos(true);
              }}
              disabled={cargando}
              title="Refrescar datos"
              className="p-2 rounded-lg bg-red-700 hover:bg-red-800 text-white border border-red-500/40 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${cargando ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Barra de métricas rápidas */}
        <div className="grid grid-cols-2 md:grid-cols-4 bg-slate-50 border-t border-slate-200 divide-x divide-slate-200 text-center py-3">
          <div className="px-4">
            <p className="text-xs text-slate-500 font-medium">Órdenes Disponibles</p>
            <p className="text-lg font-bold text-slate-800">{compras.length} OCs</p>
          </div>
          <div className="px-4">
            <p className="text-xs text-slate-500 font-medium">Receptor en Muelle</p>
            <p className="text-lg font-bold text-slate-800 truncate">{receptor ? receptor.nombre : 'Sin asignar'}</p>
          </div>
          <div className="px-4">
            <p className="text-xs text-slate-500 font-medium">Muelle Asignado</p>
            <p className="text-lg font-bold text-emerald-600">Andén 1</p>
          </div>
          <div className="px-4">
            <p className="text-xs text-slate-500 font-medium">Actas Registradas</p>
            <p className="text-lg font-bold text-[#e52521]">{historial.length} Recepciones</p>
          </div>
        </div>
      </div>

      {/* Alerta de Error de Carga si existe */}
      {errorCarga && (
        <div className="mb-6 p-4 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm flex items-center space-x-2">
          <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0" />
          <span>{errorCarga}</span>
        </div>
      )}

      {/* Modal / Alerta de Éxito al Confirmar Recepción */}
      {exitoRecepcion && (
        <div className="mb-8 p-6 rounded-xl bg-emerald-50 border-2 border-emerald-300 shadow-md">
          <div className="flex items-start justify-between">
            <div className="flex items-start space-x-3">
              <div className="p-2 bg-emerald-600 text-white rounded-lg shadow-sm">
                <CheckCircle className="w-6 h-6" />
              </div>
              <div>
                <h3 className="text-lg font-bold text-emerald-900">
                  ¡Recepción en Muelle Confirmada con Éxito!
                </h3>
                <p className="text-sm text-emerald-700 mt-0.5">
                  Acta registrada bajo el folio <strong>REC-00{exitoRecepcion.recepcion?.id || '1'}</strong>
                  {exitoRecepcion.recepcion?.nro_guia_proveedor && <> (guía del proveedor <strong>{exitoRecepcion.recepcion.nro_guia_proveedor}</strong>)</>}.{' '}
                  {exitoRecepcion.inventario?.registrado ? (
                    <>Inventario registró el ingreso de las unidades aptas (movimiento <strong className="text-emerald-900">#{exitoRecepcion.inventario.id_movimiento_ingreso}</strong>).</>
                  ) : (
                    <>{exitoRecepcion.inventario?.motivo || 'No se registró ingreso en Inventario.'}</>
                  )}
                </p>
                <div className="mt-3 flex flex-wrap gap-2 text-xs">
                  <span className="bg-emerald-100 text-emerald-800 font-semibold px-2.5 py-1 rounded">
                    Estado: {exitoRecepcion.resumen?.estado_recepcion || 'CONFORME'}
                  </span>
                  <span className="bg-white text-slate-700 border border-emerald-200 font-semibold px-2.5 py-1 rounded">
                    Total recibido: {exitoRecepcion.resumen?.total_recibido} unidades
                  </span>
                  <span className="bg-emerald-600 text-white font-bold px-2.5 py-1 rounded">
                    Ingresadas a Inventario: {exitoRecepcion.resumen?.total_apto_inventario} unidades
                  </span>
                </div>
              </div>
            </div>
            <button
              onClick={() => setExitoRecepcion(null)}
              className="text-emerald-700 hover:text-emerald-900 text-sm font-semibold p-1"
            >
              Cerrar
            </button>
          </div>
        </div>
      )}

      {vistaActiva === 'formulario' ? (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
          {/* COLUMNA IZQUIERDA: Selector de OC y Detalle de Líneas (2 columnas) */}
          <div className="lg:col-span-2 space-x-0 space-y-6">
            {/* Panel 1: Selector de Orden de Compra */}
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center space-x-2">
                  <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
                    1
                  </span>
                  <h2 className="text-base font-bold text-slate-900">
                    Seleccionar Orden de Compra Arribada
                  </h2>
                </div>
                <span className="text-xs text-slate-500">Módulo Compras</span>
              </div>

              {/* Selector en desplegable */}
              <div className="mb-4">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-600 mb-1.5">
                  Orden de Compra (OC) y Proveedor
                </label>
                <select
                  value={ocSeleccionadaId || ''}
                  onChange={(e) => {
                    setOcSeleccionadaId(Number(e.target.value));
                    setExitoRecepcion(null);
                  }}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-slate-800 text-sm font-medium focus:ring-2 focus:ring-[#e52521] focus:border-[#e52521] transition-all"
                >
                  {compras.map((c) => (
                    <option key={c.id_oc} value={c.id_oc}>
                      {etiquetaOc(c)} · {c.proveedor} ({c.detalles?.length || 0} sets LEGO) — [{c.estado}]
                    </option>
                  ))}
                </select>
              </div>

              {/* Ficha informativa de la OC seleccionada */}
              {ocActual && (
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
                  <div>
                    <span className="text-slate-400 block font-medium">Orden de Compra:</span>
                    <span className="font-bold font-mono text-slate-800 flex items-center mt-0.5">
                      <ClipboardList className="w-3.5 h-3.5 mr-1 text-[#e52521]" />
                      {etiquetaOc(ocActual)}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-medium">Proveedor:</span>
                    <span className="font-bold text-slate-800 flex items-center mt-0.5">
                      <Building2 className="w-3.5 h-3.5 mr-1 text-[#e52521]" />
                      {ocActual.proveedor}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-medium">Fecha Esperada:</span>
                    <span className="font-bold text-slate-800 flex items-center mt-0.5">
                      <Calendar className="w-3.5 h-3.5 mr-1 text-slate-500" />
                      {ocActual.fecha_entrega_esperada ? formatearDia(ocActual.fecha_entrega_esperada) : 'Inmediata'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-400 block font-medium">Estado en Compras:</span>
                    <span className={`inline-block mt-0.5 px-2 py-0.5 rounded font-bold uppercase tracking-wider ${
                      ocActual.estado === 'CON_PROBLEMAS'
                        ? 'bg-amber-100 text-amber-800'
                        : ocActual.estado === 'EMITIDA'
                        ? 'bg-blue-100 text-blue-800'
                        : 'bg-slate-100 text-slate-700'
                    }`}>
                      {ocActual.estado}
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Panel 2: Conteo Físico por Línea de Producto */}
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center space-x-2">
                  <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
                    2
                  </span>
                  <h2 className="text-base font-bold text-slate-900">
                    Contraste Físico de Sets LEGO (Descarga en Muelle)
                  </h2>
                </div>
                <span className="text-xs text-slate-500">
                  {ocActual?.detalles?.length || 0} líneas en la orden
                </span>
              </div>

              <p className="text-xs text-slate-500 mb-4">
                Ingresa la cantidad física efectivamente descargada y consigna si existen cajas golpeadas, aplastadas o con sellos rotos. Solo las unidades <strong>Aptas</strong> ingresarán como stock disponible, en la bodega de Inventario que elijas por línea.
              </p>

              {errorBodegas && (
                <div className="mb-4 p-3 rounded-lg bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start justify-between gap-3">
                  <div className="flex items-start space-x-2">
                    <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                    <span>
                      {errorBodegas} Sin bodegas no se pueden ingresar unidades aptas a Inventario.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => cargarAuxiliares(true)}
                    className="font-bold text-amber-800 hover:underline whitespace-nowrap"
                  >
                    Reintentar
                  </button>
                </div>
              )}

              {/* Lista de productos */}
              <div className="space-y-4">
                {ocActual?.detalles?.map((det) => {
                  const pendiente = pendienteDe(det);
                  const completo = pendiente === 0;
                  const recibidasAntes = Number(det.cantidad_recibida) || 0;
                  const aptasAntes = Number(det.cantidad_apta) || 0;
                  const danadasAntes = Number(det.cantidad_danada) || 0;

                  // Cabecera común: nombre, SKU, "Pendientes: N de M" y lo que ya llegó
                  const cabeceraProducto = (
                    <div className="flex items-center space-x-3">
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center font-bold text-xs shadow-sm ${
                        completo ? 'bg-slate-300 text-white' : 'bg-[#e52521] text-white'
                      }`}>
                        <Package className={`w-5 h-5 ${completo ? 'text-white' : 'text-amber-300'}`} />
                      </div>
                      <div>
                        <p className="text-sm font-bold text-slate-900">
                          {det.nombre_producto || `Set LEGO #${det.id_producto}`}
                        </p>
                        <p className="text-xs text-slate-500 font-mono">
                          SKU: {det.sku || 'sin dato en Inventario'} · Peso unit: {det.peso_unitario_kg != null ? `${det.peso_unitario_kg} kg` : 'sin dato'}
                        </p>
                        {recibidasAntes > 0 && (
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            En recepciones anteriores llegaron{' '}
                            <strong className="text-emerald-700">{aptasAntes} aptas</strong>
                            {' '}y{' '}
                            <strong className={danadasAntes > 0 ? 'text-red-700' : 'text-slate-600'}>
                              {danadasAntes} dañadas
                            </strong>
                            .
                          </p>
                        )}
                      </div>
                    </div>
                  );
                  const etiquetaPendientes = (
                    <span className="text-xs bg-slate-200 text-slate-700 font-bold px-2 py-0.5 rounded whitespace-nowrap">
                      Pendientes: {pendiente} de {det.cantidad_esperada}
                    </span>
                  );

                  // Producto ya recibido completo: atenuado, sin inputs y fuera del envío
                  if (completo) {
                    return (
                      <div
                        key={det.id_producto}
                        className="p-4 rounded-xl border border-slate-200 bg-slate-50 opacity-60"
                        aria-disabled="true"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          {cabeceraProducto}
                          <div className="flex items-center space-x-2">
                            {etiquetaPendientes}
                            <span className="text-xs bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded flex items-center whitespace-nowrap">
                              <CheckCircle className="w-3.5 h-3.5 mr-1" />
                              Recibido completo
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  }

                  const conteo = conteoLineas[det.id_producto] || { recibida: pendiente, danada: 0, motivo: '', bodega: null };
                  const aptas = Math.max(0, (Number(conteo.recibida) || 0) - (Number(conteo.danada) || 0));
                  const hayDano = Number(conteo.danada) > 0;
                  const hayFaltante = Number(conteo.recibida) < pendiente;

                  return (
                    <div
                      key={det.id_producto}
                      className={`p-4 rounded-xl border transition-all ${
                        hayDano
                          ? 'border-red-200 bg-red-50/30'
                          : hayFaltante
                          ? 'border-amber-200 bg-amber-50/20'
                          : 'border-slate-200 bg-slate-50/40 hover:bg-slate-50'
                      }`}
                    >
                      {/* Cabecera del set LEGO */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3 pb-2 border-b border-slate-200/60">
                        {cabeceraProducto}

                        <div className="flex items-center space-x-2">
                          {etiquetaPendientes}
                          <button
                            type="button"
                            onClick={() => handleRecibirTodo(det.id_producto, pendiente)}
                            className="text-xs font-semibold text-[#e52521] hover:underline"
                          >
                            Recibir todo conforme
                          </button>
                        </div>
                      </div>

                      {/* Inputs de conteo */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                        {/* Cantidad recibida */}
                        <div>
                          <label className="block text-slate-600 font-bold mb-1">
                            Cant. Recibida (Física):
                          </label>
                          <input
                            type="number"
                            min="0"
                            max={pendiente}
                            value={conteo.recibida}
                            onChange={(e) =>
                              handleCambioConteo(det.id_producto, 'recibida', Math.max(0, parseInt(e.target.value) || 0))
                            }
                            className="w-full px-3 py-1.5 rounded-lg border border-slate-300 bg-white font-bold text-slate-800 text-sm focus:ring-1 focus:ring-[#e52521]"
                          />
                        </div>

                        {/* Cantidad dañada */}
                        <div>
                          <label className="block text-slate-600 font-bold mb-1">
                            Cant. Dañada / Aplastada:
                          </label>
                          <input
                            type="number"
                            min="0"
                            max={conteo.recibida}
                            value={conteo.danada}
                            onChange={(e) =>
                              handleCambioConteo(det.id_producto, 'danada', Math.max(0, parseInt(e.target.value) || 0))
                            }
                            className={`w-full px-3 py-1.5 rounded-lg border font-bold text-sm focus:ring-1 ${
                              hayDano
                                ? 'border-red-400 bg-red-50 text-red-700'
                                : 'border-slate-300 bg-white text-slate-800'
                            }`}
                          />
                        </div>

                        {/* Unidades aptas calculadas */}
                        <div className="flex flex-col justify-end">
                          <span className="text-slate-500 font-medium mb-1">Aptas para Inventario:</span>
                          <div className="h-9 px-3 rounded-lg bg-emerald-100 border border-emerald-300 flex items-center justify-between text-emerald-900 font-bold text-sm">
                            <span className="flex items-center">
                              <CheckCircle className="w-4 h-4 mr-1 text-emerald-600" />
                              {aptas} un.
                            </span>
                            <span className="text-[10px] text-emerald-700 uppercase font-semibold">INGRESO</span>
                          </div>
                        </div>

                        {/* Bodega de Inventario donde ingresan las aptas */}
                        <div>
                          <label className="block text-slate-600 font-bold mb-1">
                            Bodega de Ingreso:
                          </label>
                          <select
                            value={conteo.bodega ?? ''}
                            onChange={(e) =>
                              handleCambioConteo(det.id_producto, 'bodega', e.target.value ? Number(e.target.value) : null)
                            }
                            disabled={aptas === 0}
                            className={`w-full px-2.5 py-1.5 rounded-lg border bg-white text-slate-800 text-xs font-medium disabled:bg-slate-100 disabled:text-slate-400 ${
                              aptas > 0 && !conteo.bodega ? 'border-red-400' : 'border-slate-300'
                            }`}
                          >
                            <option value="">{aptas === 0 ? 'Sin unidades aptas' : 'Seleccionar bodega...'}</option>
                            {bodegas.map((b) => (
                              <option key={b.id_bodega} value={b.id_bodega}>
                                {b.nombre_bodega}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* Motivo de daño si hay unidades dañadas */}
                      {hayDano && (
                        <div className="mt-3 pt-2 border-t border-red-200/60">
                          <label className="block text-[11px] font-bold text-red-800 mb-1">
                            Motivo del daño o no conformidad:
                          </label>
                          <select
                            value={conteo.motivo || ''}
                            onChange={(e) => handleCambioConteo(det.id_producto, 'motivo', e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded border border-red-300 bg-white text-xs text-red-900 focus:ring-1 focus:ring-red-500"
                          >
                            <option value="">Seleccionar motivo de inspección...</option>
                            <option value="Caja aplastada por estiba pesada">Caja aplastada por estiba pesada</option>
                            <option value="Golpe severo en esquinas de caja">Golpe severo en esquinas de caja</option>
                            <option value="Sellos de fábrica LEGO rotos o abiertos">Sellos de fábrica LEGO rotos o abiertos</option>
                            <option value="Humedad / filtración durante traslado">Humedad / filtración durante traslado</option>
                            <option value="Empaque rasgado / código de barra ilegible">Empaque rasgado / código de barra ilegible</option>
                          </select>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* COLUMNA DERECHA: Datos del Muelle, Resumen Transaccional y Confirmación (1 columna) */}
          <div className="space-y-6">
            {/* Panel 3: Datos del Muelle y Operador */}
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
              <div className="flex items-center space-x-2 mb-4">
                <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
                  3
                </span>
                <h2 className="text-base font-bold text-slate-900">
                  Andén y Operador Receptor
                </h2>
              </div>

              <div className="space-y-3.5 text-xs">
                <div>
                  <label className="block text-slate-600 font-bold mb-1">Muelle de Descarga:</label>
                  <select
                    value={muelleAsignado}
                    onChange={(e) => setMuelleAsignado(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-800 font-medium"
                  >
                    <option value="Andén 1 (Muelle Central)">Andén 1 (Muelle Central)</option>
                    <option value="Andén 2 (Descarga Contenedores)">Andén 2 (Descarga Contenedores)</option>
                    <option value="Andén 3 (Muelle Express)">Andén 3 (Muelle Express)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 font-bold mb-1">Operador Receptor (RRHH): *</label>
                  <div className="flex items-center space-x-2">
                    <UserCheck className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <select
                      value={receptorId ?? ''}
                      onChange={(e) => {
                        setReceptorId(e.target.value ? Number(e.target.value) : null);
                        setErrorRecepcion(null);
                      }}
                      className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-800 font-medium"
                    >
                      <option value="">Seleccionar receptor...</option>
                      {empleados.map((emp) => (
                        <option key={emp.id_empleado} value={emp.id_empleado}>
                          {emp.nombre} — {emp.cargo} (#{emp.id_empleado})
                        </option>
                      ))}
                    </select>
                  </div>
                  {errorReceptores && (
                    <p className="mt-1 text-[11px] text-red-600" role="alert">{errorReceptores}</p>
                  )}
                </div>

                <div>
                  <label className="block text-slate-600 font-bold mb-1">Proveedor (desde la OC):</label>
                  <div className="flex items-center space-x-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <Building2 className="w-4 h-4 text-[#e52521]" />
                    <span className="font-bold text-slate-800">
                      {ocActual?.proveedor || '—'}
                      {ocActual?.id_proveedor ? ` (#${ocActual.id_proveedor})` : ''}
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 font-bold mb-1">N° Guía de Despacho del Proveedor: *</label>
                  <input
                    type="text"
                    value={guiaProveedor}
                    onChange={(e) => setGuiaProveedor(e.target.value)}
                    placeholder="Ej: GD-LEGO-99214"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 font-mono text-slate-800 uppercase"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 font-bold mb-1">Observaciones del Acta:</label>
                  <textarea
                    rows={2}
                    value={observacionGeneral}
                    onChange={(e) => setObservacionGeneral(e.target.value)}
                    placeholder="Detalles sobre el transporte, transportista del proveedor o embalaje..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 text-slate-800"
                  />
                </div>
              </div>
            </div>

            {/* Panel 4: Resumen de Inventario y Botón de Confirmación */}
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
              <div className="flex items-center space-x-2 mb-4">
                <span className="w-6 h-6 rounded-full bg-[#e52521] text-white flex items-center justify-center text-xs font-bold">
                  4
                </span>
                <h2 className="text-base font-bold text-slate-900">
                  Resumen Transaccional de Entrada
                </h2>
              </div>

              <div className="space-y-2.5 py-3 border-y border-slate-100 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span className="font-medium">Sets pendientes de la OC:</span>
                  <span className="font-bold text-slate-900 font-mono">{totalPendiente} un.</span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span className="font-medium">Sets efectivamente descargados:</span>
                  <span className="font-bold text-slate-900 font-mono">{totalRecibido} un.</span>
                </div>
                <div className="flex justify-between text-red-600">
                  <span className="font-medium">Cajas dañadas (merma/rechazo):</span>
                  <span className="font-bold font-mono">-{totalDanado} un.</span>
                </div>
                <div className="pt-2 border-t border-slate-200 flex justify-between items-baseline bg-emerald-50/70 p-3 rounded-xl border border-emerald-200/80">
                  <div>
                    <span className="font-bold text-emerald-900 text-xs block">Ingreso a Inventario</span>
                    <span className="text-[10px] text-emerald-700">Unidades conformes a bodega</span>
                  </div>
                  <span className="font-black text-2xl text-emerald-700 font-mono">{totalAptoInventario} un.</span>
                </div>
              </div>

              {/* Mensaje de estado preliminar */}
              <div className="mt-4">
                {todoRecibido ? (
                  <div className="p-3 rounded-xl text-xs font-semibold flex items-start space-x-2 bg-emerald-50 border border-emerald-200 text-emerald-800">
                    <CheckCircle className="w-4 h-4 text-emerald-600 flex-shrink-0 mt-0.5" />
                    <span>{MENSAJE_TODO_RECIBIDO}</span>
                  </div>
                ) : tieneErroresValidacion ? (
                  <div className="p-3 rounded-xl text-xs font-semibold flex items-start space-x-2 bg-red-50 border border-red-200 text-red-800">
                    <XCircle className="w-4 h-4 text-red-600 flex-shrink-0 mt-0.5" />
                    <span>{mensajeErrorValidacion}</span>
                  </div>
                ) : esConforme100 ? (
                  <div className="p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-emerald-50 border border-emerald-200 text-emerald-800">
                    <CheckCircle className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                    <span>Recepción 100% Conforme (Sin Daños)</span>
                  </div>
                ) : (
                  <div className="p-3 rounded-xl text-xs font-semibold flex items-center space-x-2 bg-amber-50 border border-amber-200 text-amber-800">
                    <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                    <span>
                      {totalDanado > 0 ? `Recepción con ${totalDanado} cajas dañadas` : 'Recepción Parcial con faltante'}
                    </span>
                  </div>
                )}
              </div>

              {/* Mensaje de error de backend si hubo */}
              {errorRecepcion && (
                <div className="mt-3 p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                  {errorRecepcion}
                </div>
              )}

              {/* Botón de Confirmación */}
              <button
                type="button"
                onClick={handleConfirmarRecepcion}
                disabled={registrando || todoRecibido || tieneErroresValidacion || totalRecibido <= 0 || !receptorId || !guiaProveedor.trim()}
                className="mt-6 w-full py-3.5 px-4 rounded-xl bg-[#e52521] hover:bg-red-700 disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none disabled:cursor-not-allowed font-bold text-sm tracking-wide text-white shadow-md transition-all flex items-center justify-center space-x-2 hover:shadow-lg active:scale-[0.98]"
              >
                {registrando ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" />
                    <span>Registrando transacción...</span>
                  </>
                ) : (
                  <>
                    <ArrowDownLeft className="w-5 h-5 text-white" />
                    <span>Confirmar Recepción e Ingresar a Inventario</span>
                  </>
                )}
              </button>

              <p className="text-[11px] text-slate-500 text-center mt-2.5">
                Inventario registra primero el ingreso de las unidades aptas; si no responde, no se guarda nada y se puede reintentar.
              </p>
            </div>
          </div>
        </div>
      ) : (
        /* VISTA DE HISTORIAL DE RECEPCIONES EN MUELLE */
        <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-6">
          <div className="flex items-center justify-between mb-6">
            <div>
              <h2 className="text-lg font-bold text-slate-900 flex items-center">
                <Clock className="w-5 h-5 mr-2 text-[#e52521]" />
                Bitácora Histórica de Recepciones en Muelle
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Registro inmutable de descargas físicas y actas de recepción con inventario alimentado.
              </p>
            </div>
            <button
              onClick={() => setVistaActiva('formulario')}
              className="text-xs font-bold text-[#e52521] bg-red-50 hover:bg-red-100 px-3 py-1.5 rounded-lg transition-colors"
            >
              ← Volver al formulario de descarga
            </button>
          </div>

          {historial.length === 0 ? (
            <div className="py-12 text-center text-slate-400">
              <Inbox className="w-12 h-12 mx-auto mb-2 text-slate-300" />
              <p className="text-sm font-medium">Aún no se han registrado actas de recepción en este muelle.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-100 text-slate-700 font-bold uppercase tracking-wider border-b border-slate-200">
                    <th className="py-3 px-4">Folio Acta</th>
                    <th className="py-3 px-4">Orden Compra</th>
                    <th className="py-3 px-4">Proveedor</th>
                    <th className="py-3 px-4">Guía Proveedor</th>
                    <th className="py-3 px-4">Fecha y Hora</th>
                    <th className="py-3 px-4">Receptor</th>
                    <th className="py-3 px-4">Estado</th>
                    <th className="py-3 px-4 text-right">Líneas</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {historial.map((rec) => (
                    <tr key={rec.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-3 px-4 font-mono font-bold text-[#e52521]">
                        REC-00{rec.id}
                      </td>
                      <td className="py-3 px-4 font-bold text-slate-900">
                        {/* Las OC completadas salen de la vista de Compras y no traen folio: se muestra el id */}
                        OC-{rec.id_oc}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {rec.proveedor || (rec.id_proveedor ? `Proveedor #${rec.id_proveedor}` : '—')}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-600">
                        {rec.nro_guia_proveedor || '—'}
                      </td>
                      <td className="py-3 px-4 text-slate-500">
                        {new Date(rec.fecha_recepcion).toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {rec.nombre_empleado || `Empleado #${rec.id_empleado_receptor}`}
                      </td>
                      <td className="py-3 px-4">
                        <span className={`inline-block px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                          rec.estado === 'CONFORME'
                            ? 'bg-emerald-100 text-emerald-800'
                            : rec.estado === 'PARCIAL'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-red-100 text-red-800'
                        }`}>
                          {rec.estado}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right font-medium text-slate-600">
                        {rec.detalles?.length || 1} sets
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
