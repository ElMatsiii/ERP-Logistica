import { Request, Response } from 'express';
import { LogisticaService, ValidationError } from '../services/logistica.service.js';
import { obtenerClienteInventario } from '../integrations/inventario/index.js';
import { obtenerClienteVentas } from '../integrations/ventas/index.js';
import { RrhhError } from '../integrations/rrhh/index.js';
import { OperadoresService } from '../services/operadores.service.js';
import { SincronizacionVentasService } from '../services/sincronizacionVentas.service.js';
import { esErrorDeConexion, type ResponsableEvento } from '../repositories/logistica.repository.js';

function responderErrorControlador(res: Response, error: any, mensajePorDefecto: string) {
  if (error instanceof ValidationError) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  if (error instanceof RrhhError) {
    return res.status(503).json({ error: error.message });
  }
  if (esErrorDeConexion(error)) {
    return res.status(503).json({
      error: 'No hay conexión con la base de datos de Logística. Intente nuevamente en unos momentos.',
    });
  }
  return res.status(500).json({ error: mensajePorDefecto, detalle: error?.message });
}

/**
 * Responsable de una acción: el usuario autenticado por el middleware autenticar (token o x-user-*).
 * Nunca se toma del body. Si no hay usuario, el servicio responde 401.
 */
function responsableDe(req: Request): ResponsableEvento {
  return { id_empleado: req.usuario?.id_empleado as number, nombre: req.usuario?.nombre as string };
}

export class LogisticaController {
  private service: LogisticaService;
  private operadores: OperadoresService;
  private sincronizacionVentas: SincronizacionVentasService;

  constructor(
    service?: LogisticaService,
    operadores?: OperadoresService,
    sincronizacionVentas?: SincronizacionVentasService
  ) {
    this.service = service || new LogisticaService();
    this.operadores = operadores || new OperadoresService();
    this.sincronizacionVentas = sincronizacionVentas || new SincronizacionVentasService();
  }

  /** GET /operadores?disponibles=true: operadores de OT según RRHH (rol de despacho o coordinación). */
  getOperadores = async (req: Request, res: Response) => {
    try {
      const disponibles = String(req.query.disponibles ?? '').toLowerCase() === 'true';
      res.json(await this.operadores.listarOperadores({ disponibles }));
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al listar operadores:', error);
      res.status(500).json({ error: 'Error al consultar operadores' });
    }
  };

  /** GET /receptores: quienes pueden recibir en muelle según RRHH (LOG_RECEPCION o LOG_COORDINADOR). */
  getReceptores = async (_req: Request, res: Response) => {
    try {
      res.json(await this.operadores.listarReceptores());
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al listar receptores:', error);
      res.status(500).json({ error: 'Error al consultar receptores' });
    }
  };

  getPedidosPendientes = async (req: Request, res: Response) => {
    try {
      const forzar = String(req.query.refrescar ?? '').toLowerCase() === 'true';

      if (forzar) {
        // Al pulsar "Actualizar Datos", esperar el pull fresco antes de responder
        try {
          await this.sincronizacionVentas.sincronizarAutomatica({
            forzar: true,
            usuario_sesion_id_empleado: req.usuario?.id_empleado,
          });
        } catch (syncError: any) {
          console.warn(
            '[Ventas] Sincronización forzada al consultar pedidos pendientes falló:',
            syncError?.message || syncError
          );
        }
      } else {
        // En carga normal de vista, disparar sincronización en segundo plano sin bloquear la respuesta
        // (el servidor además sincroniza automáticamente al arrancar y cada 30 s)
        void this.sincronizacionVentas
          .sincronizarAutomatica({
            forzar: false,
            usuario_sesion_id_empleado: req.usuario?.id_empleado,
          })
          .catch((syncError: any) => {
            console.warn(
              '[Ventas] Sincronización en segundo plano al consultar pedidos pendientes falló:',
              syncError?.message || syncError
            );
          });
      }

      const pedidos = await this.service.getPedidosPendientes();
      res.json(pedidos);
    } catch (error: any) {
      console.error('Error al obtener pedidos pendientes:', error);
      responderErrorControlador(res, error, 'Error interno al consultar pedidos pendientes');
    }
  };

  getOtById = async (req: Request, res: Response) => {
    try {
      const id = String(req.params.id);
      const ot = await this.service.getOtById(id);
      res.json(ot);
    } catch (error: any) {
      if (!(error instanceof ValidationError)) {
        console.error(`Error al obtener OT ${req.params.id}:`, error);
      }
      responderErrorControlador(res, error, 'Error interno al consultar orden de trabajo');
    }
  };

  getTransportistas = async (req: Request, res: Response) => {
    try {
      const transportistas = await this.service.getTransportistas();
      res.json(transportistas);
    } catch (error: any) {
      console.error('Error al obtener transportistas:', error);
      responderErrorControlador(res, error, 'Error interno al consultar transportistas');
    }
  };

  cotizar = async (req: Request, res: Response) => {
    try {
      const resultado = await this.service.cotizarEnvio(req.body);
      res.json(resultado);
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al cotizar envío:', error);
      res.status(500).json({ error: 'Error al calcular cotización', detalle: error.message });
    }
  };

  emitirGuia = async (req: Request, res: Response) => {
    try {
      // usuario_responsable del body se descarta: el responsable es siempre el usuario autenticado
      const { usuario_responsable: _ignorado, ...payload } = req.body ?? {};
      const resultado = await this.service.emitirGuia(payload, responsableDe(req));
      res.status(201).json(resultado);
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al emitir guía de despacho:', error);
      res.status(500).json({ error: 'Error transaccional al emitir guía', detalle: error.message });
    }
  };

  /** Reintenta que Inventario confirme el egreso de una guía en 'Pendiente de stock' o 'Error de stock' */
  reintentarStockGuia = async (req: Request, res: Response) => {
    try {
      const resultado = await this.service.reintentarConfirmacionStock(String(req.params.id), responsableDe(req));
      res.json(resultado);
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error(`Error al reintentar stock de la guía ${req.params.id}:`, error);
      res.status(500).json({ error: 'Error al reintentar la confirmación de stock', detalle: error.message });
    }
  };

  getTracking = async (req: Request, res: Response) => {
    try {
      const { estado, transportista, fecha, busqueda } = req.query;
      const guias = await this.service.getTracking({
        estado: estado as string | undefined,
        transportista: transportista as string | undefined,
        fecha: fecha as string | undefined,
        busqueda: busqueda as string | undefined,
      });
      res.json(guias);
    } catch (error: any) {
      console.error('Error al consultar tracking:', error);
      responderErrorControlador(res, error, 'Error interno al consultar bitácora de tracking');
    }
  };

  registrarEventoTracking = async (req: Request, res: Response) => {
    try {
      const id_guia = String(req.params.id_guia);
      const { estado, observacion } = req.body ?? {};
      const resultado = await this.service.registrarEventoTracking(id_guia, estado, responsableDe(req), observacion);
      res.status(201).json({
        mensaje: 'Evento registrado exitosamente en bitácora',
        ...resultado,
      });
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error(`Error al registrar evento para guía ${req.params.id_guia}:`, error);
      res.status(500).json({ error: 'Error al registrar evento de tracking', detalle: error.message });
    }
  };

  derivarEntregaFallida = async (req: Request, res: Response) => {
    try {
      const derivacion = await this.service.derivarEntregaFallida(String(req.params.id_guia));
      res.json(derivacion);
    } catch (error: any) {
      if (error instanceof ValidationError) return res.status(error.statusCode).json({ error: error.message });
      res.status(500).json({ error: 'Error al derivar la entrega fallida' });
    }
  };

  vincularCasoPostventa = async (req: Request, res: Response) => {
    try {
      const incidencia = await this.service.vincularCasoPostventa(Number(req.params.id), req.body?.id_caso_postventa);
      res.json({ incidencia });
    } catch (error: any) {
      if (error instanceof ValidationError) return res.status(error.statusCode).json({ error: error.message });
      res.status(500).json({ error: 'Error al vincular el caso de Postventa' });
    }
  };

  getComprasPendientes = async (req: Request, res: Response) => {
    try {
      const compras = await this.service.getComprasPendientes();
      res.json(compras);
    } catch (error: any) {
      console.error('Error al obtener compras pendientes:', error);
      responderErrorControlador(res, error, 'Error al consultar órdenes de compra');
    }
  };

  getCompraById = async (req: Request, res: Response) => {
    try {
      const id = Number(req.params.id);
      const compra = await this.service.getCompraById(id);
      res.json(compra);
    } catch (error: any) {
      if (!(error instanceof ValidationError)) {
        console.error(`Error al obtener orden de compra ${req.params.id}:`, error);
      }
      responderErrorControlador(res, error, 'Error al consultar orden de compra');
    }
  };

  registrarRecepcion = async (req: Request, res: Response) => {
    try {
      const payload = {
        ...req.body,
        id_empleado_receptor: req.body?.id_empleado_receptor || req.usuario?.id_empleado,
      };
      const resultado = await this.service.registrarRecepcion(payload);
      res.status(201).json(resultado);
    } catch (error: any) {
      if (!(error instanceof ValidationError)) {
        console.error('Error al registrar recepción en muelle:', error);
      }
      responderErrorControlador(res, error, 'Error transaccional al registrar recepción');
    }
  };

  getHistorialRecepciones = async (req: Request, res: Response) => {
    try {
      const recepciones = await this.service.getHistorialRecepciones();
      res.json(recepciones);
    } catch (error: any) {
      console.error('Error al obtener historial de recepciones:', error);
      responderErrorControlador(res, error, 'Error al consultar historial de recepciones');
    }
  };

  getEmpleados = async (_req: Request, res: Response) => {
    try {
      res.json(await this.service.getEmpleados());
    } catch (error: any) {
      console.error('Error al obtener empleados:', error);
      responderErrorControlador(res, error, 'Error al consultar empleados');
    }
  };

  /** Bodegas de Inventario (503 si Inventario no responde) */
  getBodegas = async (_req: Request, res: Response) => {
    try {
      res.json(await this.service.getBodegas());
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al obtener bodegas:', error);
      res.status(500).json({ error: 'Error al consultar bodegas', detalle: error.message });
    }
  };

  /** Modo del cliente de Inventario (real o simulado) y si responde. 503 si no responde. */
  getEstadoInventario = async (_req: Request, res: Response) => {
    const estado = await obtenerClienteInventario().verificarConexion();
    res.status(estado.ok ? 200 : 503).json(estado);
  };

  /** Modo del cliente de Ventas (real o simulado) y si responde. 503 si no responde. */
  getEstadoVentas = async (_req: Request, res: Response) => {
    const estado = await obtenerClienteVentas().verificarConexion();
    res.status(estado.ok ? 200 : 503).json(estado);
  };

  /**
   * Pull idempotente de pedidos pagados desde la API de Ventas hacia OTs en log_ot_picking.
   * Restringido a usuarios con permiso EMITIR_GUIA (LOG_DESPACHO / LOG_COORDINADOR).
   */
  sincronizarPedidosVentas = async (req: Request, res: Response) => {
    try {
      const resultado = await this.sincronizacionVentas.sincronizarPedidosPagados({
        desde: typeof req.body?.desde === 'string' ? req.body.desde : undefined,
        hasta: typeof req.body?.hasta === 'string' ? req.body.hasta : undefined,
        id_operador:
          req.body?.id_operador !== undefined && req.body?.id_operador !== null
            ? Number(req.body.id_operador)
            : undefined,
        estado_inicial: req.body?.estado_inicial,
        usuario_sesion_id_empleado: req.usuario?.id_empleado,
      });

      const nuevas = resultado.creadas.length;
      const omitidas = resultado.omitidos_existentes.length;
      const mensaje =
        nuevas > 0
          ? `Se importaron ${nuevas} órdenes de trabajo desde Ventas (${omitidas} ya existían).`
          : resultado.consultados === 0
          ? 'No se encontraron pedidos pagados nuevos en Ventas.'
          : `Sin órdenes nuevas: los ${omitidas} pedidos pagados consultados ya tenían OT registrada.`;

      res.json({ mensaje, ...resultado });
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al sincronizar pedidos desde Ventas:', error);
      res.status(500).json({ error: 'Error al sincronizar pedidos desde Ventas', detalle: error.message });
    }
  };

  /** GET /kpis: Indicadores operativos y gerenciales del módulo (solo Coordinador). */
  getKpis = async (req: Request, res: Response) => {
    try {
      const desde = typeof req.query.desde === 'string' ? req.query.desde.trim() : undefined;
      const hasta = typeof req.query.hasta === 'string' ? req.query.hasta.trim() : undefined;
      const transpRaw = typeof req.query.transportista_id === 'string' ? Number(req.query.transportista_id) : undefined;
      const transportista_id =
        transpRaw !== undefined && Number.isInteger(transpRaw) && transpRaw > 0 ? transpRaw : undefined;
      const incluirRaw = typeof req.query.incluir_historicas === 'string' ? req.query.incluir_historicas.toLowerCase() : undefined;
      const incluir_historicas = incluirRaw === 'false' ? false : true;

      const kpis = await this.service.getKpis({
        desde,
        hasta,
        transportista_id,
        incluir_historicas,
      });
      res.json(kpis);
    } catch (error: any) {
      if (error instanceof ValidationError) {
        return res.status(error.statusCode).json({ error: error.message });
      }
      console.error('Error al calcular KPIs logísticos:', error);
      res.status(500).json({ error: 'Error interno al calcular los KPIs de logística', detalle: error.message });
    }
  };
}
