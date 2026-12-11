import dotenv from 'dotenv';
import path from 'path';
import { crearApp } from './app.js';
import { checkDatabaseConnection } from './lib/prisma.js';
import { obtenerClienteInventario } from './integrations/inventario/index.js';
import { obtenerClienteVentas } from './integrations/ventas/index.js';
import { obtenerClienteRrhh, verificarRrhhConLimite } from './integrations/rrhh/index.js';
import { ConfigAuthError, leerConfigAuth, type ConfigAuth } from './config/auth.config.js';
import { leerConfigModulos } from './config/modulos.config.js';
import { SincronizacionVentasService } from './services/sincronizacionVentas.service.js';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../.env') });

// Configuración de autenticación: si es inválida (p. ej. AUTH_MODO=jwt sin JWT_SECRET), no se arranca
let configAuth: ConfigAuth;
try {
  configAuth = leerConfigAuth();
} catch (error) {
  if (error instanceof ConfigAuthError) {
    console.error(`[ERROR] Configuración de autenticación inválida: ${error.message}`);
    console.error('[ERROR] El servidor no se inicia. Revisa AUTH_MODO, JWT_SECRET y JWT_EXPIRES_IN en .env');
    process.exit(1);
  }
  throw error;
}

const PORT = process.env.PORT || 3001;
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';

// Claves de otros módulos (MODULE_API_KEYS): si faltan, solo /api/modulos responde 503
const configModulos = leerConfigModulos();
const sincronizacionVentas = new SincronizacionVentasService();

const app = crearApp({ configAuth, configModulos, sincronizacionVentas, clientUrl: CLIENT_URL });

const INTERVALO_SYNC_VENTAS_MS = (() => {
  const raw = process.env.VENTAS_SYNC_INTERVALO_MS?.trim();
  if (raw === undefined || raw === '') return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
})();

async function ejecutarSincronizacionVentasPeriodica(forzar = false) {
  try {
    const res = await sincronizacionVentas.sincronizarAutomatica({ forzar });
    if (res && res.creadas.length > 0) {
      const ids = res.creadas.map((c) => c.ot_id).join(', ');
      console.log(`[Ventas] Sincronización automática: +${res.creadas.length} nuevas OTs (${ids}).`);
    }
  } catch (err: any) {
    console.warn('[Ventas] Sincronización automática sin conexión:', err?.message || err);
  }
}

// Iniciar servidor
app.listen(PORT, async () => {
  console.log('======================================================');
  console.log(`[INFO] Servidor LesGo ERP (Logística) activo en: http://localhost:${PORT}`);
  console.log(`[INFO] Origen permitido CORS: ${CLIENT_URL}`);
  console.log(`[INFO] Autenticación: AUTH_MODO=${configAuth.modo} (token válido por ${configAuth.jwtExpiresInSeg / 3600} h)`);
  for (const advertencia of configAuth.advertencias) console.warn(`[WARN] ${advertencia}`);
  if (configModulos.claves.size > 0) {
    console.log(`[INFO] Rutas entre módulos habilitadas para: ${[...configModulos.claves.keys()].join(', ')}`);
  }
  for (const advertencia of configModulos.advertencias) console.warn(`[WARN] ${advertencia}`);
  console.log('======================================================');

  const dbOk = await checkDatabaseConnection();
  if (dbOk) {
    console.log('[OK] Conexión con PostgreSQL (Neon - esquema "logistica") verificada exitosamente.');
  } else {
    console.warn('[WARN] Base de datos PostgreSQL no detectada en DATABASE_URL.');
    console.warn('[INFO] Verifica la variable DATABASE_URL en el archivo .env');
    console.warn('[INFO] Para migrar y poblar: npm run db:setup');
  }

  // Muestra si se usará Inventario y Ventas reales (sin fallback a datos simulados)
  obtenerClienteInventario();
  obtenerClienteVentas();

  // Muestra estado de RRHH (esquema rrhh en BD)
  const rrhh = await verificarRrhhConLimite(obtenerClienteRrhh());
  if (rrhh.ok) {
    console.log(`[OK] RRHH disponible (modo ${rrhh.modo}).`);
  } else {
    console.warn(`[WARN] RRHH no disponible (modo ${rrhh.modo}): ${rrhh.error}`);
  }

  // Consumo continuo y automático de pedidos pagados desde Ventas (desactivado si VENTAS_SYNC_INTERVALO_MS=0)
  if (dbOk && INTERVALO_SYNC_VENTAS_MS > 0) {
    console.log(`[Ventas] Sincronización automática activa cada ${Math.round(INTERVALO_SYNC_VENTAS_MS / 1000)} s.`);
    void ejecutarSincronizacionVentasPeriodica(true);
    setInterval(() => {
      void ejecutarSincronizacionVentasPeriodica(true);
    }, INTERVALO_SYNC_VENTAS_MS);
  } else if (dbOk) {
    console.log('[Ventas] Sincronización automática desactivada (VENTAS_SYNC_INTERVALO_MS=0).');
  }
});
