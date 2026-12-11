import React, { useState, useEffect } from 'react';
import { Navbar, NavTabs } from './components/Navbar';
import { EmisionGuia } from './components/EmisionGuia';
import { ConsolaTracking } from './components/ConsolaTracking';
import { RecepcionMuelle } from './components/RecepcionMuelle';
import { AnaliticaKpis } from './components/AnaliticaKpis';
import { AuthProvider, useAuth } from './context/AuthContext';
import { GuiaDespacho, PestanaLogistica } from './types';
import { precargarDatosModulo } from './api/logisticaApi';
import { ShieldAlert, ArrowRight } from 'lucide-react';

function AppContent() {
  const { user, canAccessTab } = useAuth();
  // Arranca en la primera pestaña permitida del usuario (no en 'emision' por defecto)
  const [activeTab, setActiveTab] = useState<PestanaLogistica>(
    () => user.pestañas_permitidas[0] ?? 'emision'
  );
  // Mantiene montadas las pestañas visitadas (ocultas por CSS) para cambiar en 0 ms sin recargar datos ni Power BI
  const [visitedTabs, setVisitedTabs] = useState<PestanaLogistica[]>(() => [
    user.pestañas_permitidas[0] ?? 'emision',
  ]);
  const [trackingSearch, setTrackingSearch] = useState<string>('');
  const [trackingRefreshKey, setTrackingRefreshKey] = useState<number>(0);

  // Sincronización automática de pestaña al cambiar de rol/usuario
  useEffect(() => {
    if (!canAccessTab(activeTab)) {
      if (user.pestañas_permitidas.length > 0) {
        const primera = user.pestañas_permitidas[0];
        setActiveTab(primera);
        setVisitedTabs([primera]);
      }
    }
  }, [user, activeTab, canAccessTab]);

  // Registrar pestaña visitada para preservarla montada
  useEffect(() => {
    if (canAccessTab(activeTab)) {
      setVisitedTabs((prev) => (prev.includes(activeTab) ? prev : [...prev, activeTab]));
    }
  }, [activeTab, canAccessTab]);

  // Precarga silenciosa en segundo plano de las demás pestañas permitidas tras el primer render
  useEffect(() => {
    const timer = setTimeout(() => {
      precargarDatosModulo(user.pestañas_permitidas, activeTab);
    }, 350);
    return () => clearTimeout(timer);
  }, [user.id_empleado, user.pestañas_permitidas]);

  const handleGuiaEmitida = (guia: GuiaDespacho) => {
    setTrackingSearch(guia.num_seguimiento);
    setTrackingRefreshKey((k) => k + 1);
  };

  const handleGoToTracking = (numSeguimiento?: string) => {
    if (numSeguimiento) {
      setTrackingSearch(numSeguimiento);
    }
    setActiveTab('tracking');
  };

  return (
    <div className="min-h-screen bg-slate-100/70 flex flex-col font-sans">
      {/* Navbar corporativo LesGo con Selector de Roles RBAC */}
      <Navbar />

      {/* Pestañas de navegación con validación de permisos */}
      <NavTabs activeTab={activeTab} setActiveTab={setActiveTab} />

      {/* Contenido principal según pestaña activa y control de acceso */}
      <main className="flex-1 pb-16">
        {!canAccessTab(activeTab) ? (
          <div className="max-w-3xl mx-auto mt-12 p-8 bg-white rounded-2xl border border-red-200 shadow-lg text-center">
            <div className="w-16 h-16 bg-red-100 text-[#e52521] rounded-2xl flex items-center justify-center mx-auto mb-4 shadow-sm">
              <ShieldAlert className="w-8 h-8" />
            </div>
            <h2 className="text-xl font-bold text-slate-800">
              Acceso Restringido por Control de Roles (RBAC)
            </h2>
            <p className="text-sm text-slate-600 mt-2 max-w-lg mx-auto">
              El usuario actual <strong>{user.nombre}</strong> con rol <strong>{user.rol_nombre}</strong> no posee los permisos necesarios para acceder al módulo de{' '}
              <span className="font-semibold text-slate-900">
                {activeTab === 'emision' && 'Emisión de Guías'}
                {activeTab === 'tracking' && 'Consola de Tracking'}
                {activeTab === 'recepcion' && 'Recepción en Muelle'}
                {activeTab === 'analitica' && 'Analítica y KPIs'}
              </span>.
            </p>

            <div className="mt-6 flex items-center justify-center space-x-3">
              <button
                onClick={() => setActiveTab(user.pestañas_permitidas[0])}
                className="inline-flex items-center space-x-2 px-5 py-2.5 bg-[#e52521] hover:bg-red-700 text-white text-sm font-semibold rounded-xl shadow-md transition-colors"
              >
                <span>Ir a mi vista permitida</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        ) : (
          <>
            {canAccessTab('emision') && visitedTabs.includes('emision') && (
              <div className={activeTab === 'emision' ? '' : 'hidden'}>
                <EmisionGuia
                  onGuiaEmitida={handleGuiaEmitida}
                  onGoToTracking={handleGoToTracking}
                />
              </div>
            )}
            {canAccessTab('tracking') && visitedTabs.includes('tracking') && (
              <div className={activeTab === 'tracking' ? '' : 'hidden'}>
                <ConsolaTracking initialSearch={trackingSearch} refreshKey={trackingRefreshKey} />
              </div>
            )}
            {canAccessTab('recepcion') && visitedTabs.includes('recepcion') && (
              <div className={activeTab === 'recepcion' ? '' : 'hidden'}>
                <RecepcionMuelle />
              </div>
            )}
            {canAccessTab('analitica') && visitedTabs.includes('analitica') && (
              <div className={activeTab === 'analitica' ? '' : 'hidden'}>
                <AnaliticaKpis refreshKey={trackingRefreshKey} />
              </div>
            )}
          </>
        )}
      </main>

      {/* Footer corporativo */}
      <footer className="bg-white border-t border-slate-200 py-6 text-center text-xs text-slate-500">
        <div className="max-w-7xl mx-auto px-4 flex items-center justify-center">
          <div className="flex items-center space-x-2">
            <span className="font-bold text-[#e52521]">LesGo ERP</span>
            <span>-</span>
            <span>Módulo de Logística y Transporte (Grupo 6)</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;
