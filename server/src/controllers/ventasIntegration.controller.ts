import { Request, Response } from 'express';
import {
  VentasIntegrationService,
  VentasIntegrationError,
} from '../services/ventasIntegration.service.js';

export class VentasIntegrationController {
  private service: VentasIntegrationService;

  constructor(service?: VentasIntegrationService) {
    this.service = service || new VentasIntegrationService();
  }

  /**
   * GET /api/logistica/ventas/comunas
   * Lista las comunas registradas en Logística junto a su región.
   */
  getComunas = async (_req: Request, res: Response) => {
    try {
      const comunas = await this.service.getComunas();
      return res.json({
        total: comunas.length,
        comunas,
      });
    } catch (error) {
      console.error('[VentasIntegrationController] getComunas:', error);
      return res.status(500).json({ error: (error as Error).message });
    }
  };

  /**
   * GET /api/logistica/ventas/cobertura?comuna=La%20Serena
   * Verifica si Logística tiene cobertura vigente en una comuna y qué couriers la atienden.
   */
  consultarCobertura = async (req: Request, res: Response) => {
    try {
      const comunaParam = req.query.comuna;
      const comuna = typeof comunaParam === 'string' ? comunaParam : '';
      const resultado = await this.service.consultarCobertura(comuna);
      return res.json(resultado);
    } catch (error) {
      if (error instanceof VentasIntegrationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('[VentasIntegrationController] consultarCobertura:', error);
      return res.status(500).json({ error: (error as Error).message });
    }
  };

  /**
   * POST /api/logistica/ventas/cotizar-envio
   * Calcula opciones de couriers, precios y plazos de entrega para el checkout de Ventas.
   */
  cotizarEnvio = async (req: Request, res: Response) => {
    try {
      const { comuna_destino, peso_kg, productos } = req.body || {};
      const resultado = await this.service.cotizarOpcionesEnvio({
        comuna_destino,
        peso_kg,
        productos,
      });
      return res.json(resultado);
    } catch (error) {
      if (error instanceof VentasIntegrationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('[VentasIntegrationController] cotizarEnvio:', error);
      return res.status(500).json({ error: (error as Error).message });
    }
  };

  /**
   * GET /api/logistica/ventas/tracking/:criterio
   * Consulta el tracking actual de un pedido por id_pedido, num_seguimiento, guia_id u ot_id.
   */
  consultarTracking = async (req: Request, res: Response) => {
    try {
      const criterioParam = req.params.criterio;
      if (!criterioParam) {
        return res
          .status(400)
          .json({ error: 'Debe especificar un criterio de búsqueda (id_pedido o num_seguimiento).' });
      }

      const criterio = Array.isArray(criterioParam) ? criterioParam[0] : criterioParam;
      const tracking = await this.service.consultarTracking(criterio);
      if (!tracking.encontrado) {
        return res.status(404).json(tracking);
      }

      return res.json(tracking);
    } catch (error) {
      if (error instanceof VentasIntegrationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('[VentasIntegrationController] consultarTracking:', error);
      return res.status(500).json({ error: (error as Error).message });
    }
  };
}
