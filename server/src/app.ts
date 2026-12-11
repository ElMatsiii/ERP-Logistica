import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import type { ConfigAuth } from './config/auth.config.js';
import { leerConfigModulos, type ConfigModulos } from './config/modulos.config.js';
import { LogisticaController } from './controllers/logistica.controller.js';
import { obtenerClienteRrhh, verificarRrhhConLimite, type ClienteRrhh } from './integrations/rrhh/index.js';
import { checkDatabaseConnection } from './lib/prisma.js';
import { crearAutenticar } from './middleware/auth.middleware.js';
import { createLogisticaRouter } from './routes/logistica.routes.js';
import { createModulosRouter } from './routes/modulos.routes.js';
import { createSesionRouter } from './routes/sesion.routes.js';
import { createVentasIntegrationRouter } from './routes/ventasIntegration.routes.js';
import { SesionService } from './services/sesion.service.js';
import type { SincronizacionVentasService } from './services/sincronizacionVentas.service.js';

export interface OpcionesApp {
  configAuth: ConfigAuth;
  /** Claves de servicio de otros módulos (MODULE_API_KEYS). Por defecto, se leen del entorno. */
  configModulos?: ConfigModulos;
  /** Por defecto, el cliente según RRHH_MODO */
  clienteRrhh?: ClienteRrhh;
  /** Por defecto, checkDatabaseConnection (inyectable para tests sin BD) */
  verificarBd?: () => Promise<boolean>;
  /** Instancia compartida para sincronización automática con Ventas */
  sincronizacionVentas?: SincronizacionVentasService;
  /** Solo para tests */
  controller?: LogisticaController;
  clientUrl?: string;
  registrarPeticiones?: boolean;
}

/** Arma la app de Express sin abrir el puerto (index.ts la levanta; los tests usan un puerto efímero). */
export function crearApp(opciones: OpcionesApp): Express {
  const clienteRrhh = opciones.clienteRrhh ?? obtenerClienteRrhh();
  const verificarBd = opciones.verificarBd ?? checkDatabaseConnection;
  const configModulos = opciones.configModulos ?? leerConfigModulos();
  // Un solo controlador para las rutas de personas y las de otros módulos
  const controller =
    opciones.controller ?? new LogisticaController(undefined, undefined, opciones.sincronizacionVentas);
  const clientUrl = opciones.clientUrl ?? 'http://localhost:5173';

  const sesion = new SesionService(clienteRrhh, opciones.configAuth);
  const autenticar = crearAutenticar({ modo: opciones.configAuth.modo, sesion });

  const app = express();

  app.use(
    cors({
      origin: [clientUrl, 'http://localhost:5173', 'http://127.0.0.1:5173'],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      credentials: true,
    })
  );

  app.use(express.json());

  // Logger de peticiones en consola
  if (opciones.registrarPeticiones !== false) {
    app.use((req, _res, next) => {
      const timestamp = new Date().toISOString().split('T')[1].split('.')[0];
      console.log(`[${timestamp}] ${req.method} ${req.originalUrl}`);
      next();
    });
  }

  // Ruta de comprobación de salud: PÚBLICA (sin autenticación), se monta antes de cualquier middleware de auth
  app.get('/api/health', async (_req, res) => {
    // RRHH nunca hace fallar ni colgar el health: verificarRrhhConLimite no lanza y corta a los 3 s
    const [dbOk, rrhh] = await Promise.all([verificarBd(), verificarRrhhConLimite(clienteRrhh)]);
    res.json({
      status: 'ok',
      module: 'LesGo ERP - Módulo Logística y Transporte',
      schema: 'logistica',
      timestamp: new Date().toISOString(),
      database: dbOk ? 'conectado (Neon PostgreSQL - esquema logistica)' : 'sin_conexion_pg',
      rrhh,
    });
  });

  // Sesión: GET /api/auth/config y POST /api/auth/login son públicos; GET /api/auth/me exige autenticación
  app.use('/api/auth', createSesionRouter({ sesion, autenticar, configAuth: opciones.configAuth }));

  // Rutas de consulta (solo lectura) expuestas para el módulo de E-Commerce / Ventas
  app.use('/api/logistica/ventas', createVentasIntegrationRouter());
  app.use('/api/ventas-integration', createVentasIntegrationRouter());

  // Rutas de logística: todas exigen identificación (autenticar)
  app.use('/api/logistica', createLogisticaRouter({ autenticar, modoAuth: opciones.configAuth.modo, controller }));

  // Rutas de solo lectura para otros módulos (backend a backend): clave de servicio, no login de personas
  app.use('/api/modulos', createModulosRouter({ config: configModulos, controller }));

  // Manejador 404
  app.use((req, res) => {
    res.status(404).json({ error: `Ruta no encontrada: ${req.method} ${req.originalUrl}` });
  });

  // JSON mal formado u otros errores no controlados: respuesta JSON, sin exponer detalles ni el cuerpo recibido
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    const e = err as { type?: string; status?: number };
    if (e?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'El cuerpo de la petición no es JSON válido' });
    }
    if (e?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'El cuerpo de la petición es demasiado grande' });
    }
    console.error('[ERROR] Error no controlado:', (err as Error)?.message);
    res.status(500).json({ error: 'Error interno del servidor' });
  });

  return app;
}
