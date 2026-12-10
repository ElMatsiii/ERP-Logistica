import { Router } from 'express';
import { VentasIntegrationController } from '../controllers/ventasIntegration.controller.js';

/**
 * Endpoints de consulta (solo lectura) que Logística expone para consumo
 * del módulo Ecommerce / Ventas vía HTTP REST.
 */
export function createVentasIntegrationRouter(controller?: VentasIntegrationController): Router {
  const router = Router();
  const ctrl = controller || new VentasIntegrationController();

  // 1. Catálogo de comunas disponibles en Logística
  router.get('/comunas', ctrl.getComunas);

  // 2. Verificar cobertura vigente de couriers en una comuna (?comuna=...)
  router.get('/cobertura', ctrl.consultarCobertura);

  // 3. Cotizar opciones de envío (couriers, precios y plazos) para checkout
  router.post('/cotizar-envio', ctrl.cotizarEnvio);

  // 4. Consultar estado, código de seguimiento y bitácora por id_pedido o num_seguimiento
  router.get('/tracking/:criterio', ctrl.consultarTracking);

  return router;
}
