import dotenv from 'dotenv';
import path from 'path';
import { crearApp } from './app.js';
import { checkDatabaseConnection } from './lib/prisma.js';
import { obtenerClienteInventario } from './integrations/inventario/index.js';
import { obtenerClienteVentas } from './integrations/ventas/index.js';
import { obtenerClienteRrhh, verificarRrhhConLimite } from './integrations/rrhh/index.js';
import { ConfigAuthError, leerConfigAuth, type ConfigAuth } from './config/auth.config.js';
import { leerConfigModulos } from './config/modulos.config.js';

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

const app = crearApp({ configAuth, configModulos, clientUrl: CLIENT_URL });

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

  // Muestra si se usará Inventario y Ventas reales o simulados (según *_API_URL)
  obtenerClienteInventario();
  obtenerClienteVentas();

  // Muestra si RRHH se lee de la BD (esquema rrhh) o se simula (según RRHH_MODO)
  const rrhh = await verificarRrhhConLimite(obtenerClienteRrhh());
  if (rrhh.ok) {
    console.log(`[OK] RRHH disponible (modo ${rrhh.modo}).`);
  } else {
    console.warn(`[WARN] RRHH no disponible (modo ${rrhh.modo}): ${rrhh.error}`);
  }
});
