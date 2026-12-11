import { Router } from 'express';
import type { LogisticaController } from '../controllers/logistica.controller.js';
import type { ConfigModulos } from '../config/modulos.config.js';
import { crearAutenticarModulo } from '../middleware/modulo.middleware.js';

/**
 * Rutas de solo lectura para otros módulos del ERP (backend a backend), montadas en /api/modulos.
 * Se autentican con la clave de servicio de cada módulo, no con el login de personas, así que no
 * abren ninguna ruta de /api/logistica. Cada ruta lleva en su camino el módulo que la usa.
 */
export function createModulosRouter(opciones: { config: ConfigModulos; controller: LogisticaController }): Router {
  const router = Router();
  const { config, controller } = opciones;

  // CRM: tracking de guías, con el mismo formato y los mismos filtros que GET /api/logistica/tracking.
  // El adaptador del CRM agrega "/tracking" a su LOGISTICA_API_URL, así que le basta con apuntarla a
  // http://<host>:3001/api/modulos/crm y enviar sus cabeceras.
  router.get('/crm/tracking', crearAutenticarModulo({ config, permitidos: ['crm'] }), controller.getTracking);

  return router;
}
