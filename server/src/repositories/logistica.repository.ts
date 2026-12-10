import { prisma } from '../lib/prisma.js';
import { obtenerClienteRrhh, RrhhError, type ClienteRrhh, type EmpleadoSeleccionable } from '../integrations/rrhh/index.js';
import { EstadoOT, Prisma } from '@prisma/client';
import {
  mockOts,
  mockTransportistas,
  mockServicios,
  mockCoberturas,
  mockTarifas,
  mockGuias,
  mockDirecciones,
  mockComprasOc,
  mockRecepciones,
  mockComunas,
} from './fallbackData.js';

export interface FiltrosTracking {
  estado?: string;
  transportista?: string;
  fecha?: string;
  busqueda?: string;
}

/**
 * Quién registra una acción de la bitácora: siempre el usuario autenticado (req.usuario), nunca el body.
 * El nombre va a log_evento_tracking.usuario_responsable (texto que leen otros módulos).
 */
export interface ResponsableEvento {
  id_empleado: number;
  nombre: string;
}

export interface EmisionGuiaData {
  guia_id: string;
  ot_id: string;
  transportista_id: number;
  servicio_id: number;
  direccion_id: number;
  num_seguimiento: string;
  factor_volumetrico_aplicado: number;
  peso_real_total_kg: number;
  peso_volumetrico_total_kg: number;
  costo_envio: number;
  estado_inicial: string;
  /** Usuario autenticado que emite la guía: responsable del evento inicial de la bitácora */
  responsable: ResponsableEvento;
  bultos: Array<{
    largo_cm: number;
    alto_cm: number;
    ancho_cm: number;
    peso_real_kg: number;
    peso_volumetrico_kg: number;
  }>;
}

/**
 * true si Prisma no pudo llegar a la base (servidor caído, URL mala). Solo en ese caso
 * las lecturas usan los datos en memoria; cualquier otro error (FK, UNIQUE, datos) se propaga.
 * Las escrituras nunca usan memoria: el servicio usa esta función para responder 503.
 */
export function esErrorDeConexion(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  const code = (err as { code?: string } | null)?.code;
  return typeof code === 'string' && ['P1000', 'P1001', 'P1002', 'P1003', 'P1017'].includes(code);
}

const INCLUDE_GUIA_COMPLETA = {
  ot: { include: { detalles: true } },
  transportista: true,
  servicio: true,
  direccion: { include: { comuna: { include: { region: true } } } },
  bultos: true,
  eventos: { orderBy: { fecha_hora: 'asc' as const } },
};

export interface RecepcionItemData {
  id_producto: number;
  /** Bodega de Inventario donde entran las unidades aptas de la línea */
  id_bodega: number | null;
  cantidad_esperada: number;
  cantidad_recibida: number;
  cantidad_danada: number;
  motivo_dano?: string | null;
}

export interface RecepcionData {
  id_oc: number;
  id_proveedor: number;
  nro_guia_proveedor: string;
  id_empleado_receptor: number;
  estado: string;
  observacion?: string;
  detalles: RecepcionItemData[];
}

export interface CrearOtDesdePedidoVentasData {
  ot_id: string;
  id_pedido: number;
  id_operador: number;
  nombre_operador: string;
  estado: EstadoOT;
  fecha_creacion?: Date;
  cliente_id: number;
  cliente_nombre: string | null;
  cliente_rut: string | null;
  direccion: {
    comuna_id: number;
    calle: string;
    numero: string;
    depto: string | null;
    referencia: string | null;
  };
  detalles: Array<{
    id_producto: number;
    sku: string;
    nombre_producto: string;
    cant_solicitada: number;
    cant_recolectada: number;
  }>;
}

/** Respaldo cuando la BD no responde: el empleado real #23 (LOG_DESPACHO), tal como aparece en rrhh.empleado */
const EMPLEADOS_FALLBACK = [
  { id_empleado: 23, nombre: 'Maximo Sazo', cargo: 'Sin cargo vigente' },
];

/**
 * Estados de OC que admiten recepciones. Son los únicos que muestran las vistas de Compras
 * (compras.v_oc_recepcion*), y la misma regla que aplica Inventario en POST /movimientos/recepcion.
 */
export const ESTADOS_OC_RECEPCIONABLES = ['EMITIDA', 'CON_PROBLEMAS'] as const;

/**
 * Línea de una OC: una por producto (si Compras lo repite, se suman). El saldo lo calcula Compras
 * sumando todas las recepciones de la OC: apta = recibida − dañada; pendiente = max(esperada − apta, 0).
 */
export interface LineaOrdenCompraCompras {
  id: number;
  id_oc: number;
  id_producto: number;
  /** Unidades pedidas */
  cantidad_esperada: number;
  /** Σ recibidas en todas las recepciones de la OC */
  cantidad_recibida: number;
  /** Σ dañadas en todas las recepciones de la OC */
  cantidad_danada: number;
  /** recibida − dañada: lo que ya entró a Inventario */
  cantidad_apta: number;
  /** Lo que falta recibir: tope de cantidad_recibida en la próxima recepción */
  cantidad_pendiente: number;
}

/** OC de Compras con sus líneas, en la forma que usan el servicio y el cliente */
export interface OrdenCompraCompras {
  id_oc: number;
  /** OC-AAAA-NNNNN: el número que trae la guía del proveedor */
  folio: string;
  id_proveedor: number;
  proveedor: string | null;
  /** RUT del proveedor (76123456-0) */
  rut_nit: string | null;
  estado: string;
  fecha_emision: Date | null;
  /** Día comprometido por el proveedor (YYYY-MM-DD, sin hora); null si la OC no lo indica */
  fecha_entrega_esperada: string | null;
  /** Día (hora de Chile, YYYY-MM-DD) de la última recepción; null si todavía no hay ninguna */
  fecha_ultima_recepcion: string | null;
  detalles: LineaOrdenCompraCompras[];
}

/*
 * Maestros de otros módulos: rrhh.empleado (RRHH) y las vistas de Compras.
 * Logística solo los lee: siempre SELECT con Prisma.sql y valores como parámetros.
 * rrhh.* se lee únicamente a través del adaptador integrations/rrhh (ver this.rrhh).
 * Nunca se escribe en esos esquemas (el estado de la OC lo mantiene Compras).
 */

/**
 * OC que admiten recepción, desde las vistas de Compras (docs/integracion-compras.md §4):
 * compras.v_oc_recepcion (una fila por OC, solo EMITIDA o CON_PROBLEMAS) y
 * compras.v_oc_recepcion_detalle (una fila por producto, con su saldo).
 * fecha_entrega_esperada y fecha_ultima_recepcion son date: se leen como texto (YYYY-MM-DD) para
 * que el día no se corra al pasar por UTC ni por la zona horaria del navegador.
 */
const SQL_OC_COMPRAS = Prisma.sql`
  SELECT oc.id_oc,
         oc.folio,
         oc.id_proveedor,
         oc.proveedor,
         oc.rut_nit,
         oc.estado::text AS estado,
         oc.fecha_emision,
         oc.fecha_entrega_esperada::text AS fecha_entrega_esperada,
         oc.fecha_ultima_recepcion::text AS fecha_ultima_recepcion,
         COALESCE(det.detalles, '[]'::json) AS detalles
  FROM compras.v_oc_recepcion oc
  LEFT JOIN LATERAL (
    SELECT json_agg(
             json_build_object(
               'id', d.id,
               'id_oc', d.id_oc,
               'id_producto', d.id_producto,
               'cantidad_esperada', d.cantidad_esperada,
               'cantidad_recibida', d.cantidad_recibida,
               'cantidad_danada', d.cantidad_danada,
               'cantidad_apta', d.cantidad_apta,
               'cantidad_pendiente', d.cantidad_pendiente
             ) ORDER BY d.id_producto
           ) AS detalles
    FROM compras.v_oc_recepcion_detalle d
    WHERE d.id_oc = oc.id_oc
  ) det ON true`;

/**
 * Error de conexión con la BD, también cuando llega envuelto por el adaptador de RRHH
 * (RrhhError conserva el error original de Prisma en `cause`).
 */
function esErrorDeConexionRrhh(err: unknown): boolean {
  return esErrorDeConexion(err instanceof RrhhError ? err.cause : err);
}

export class LogisticaRepository {
  /**
   * Lecturas de rrhh.empleado: siempre a través del adaptador (integrations/rrhh), que respeta RRHH_MODO.
   * Se resuelve en el primer uso para que ya esté cargado el .env.
   */
  constructor(private readonly clienteRrhh?: ClienteRrhh) {}

  private get rrhh(): ClienteRrhh {
    return this.clienteRrhh ?? obtenerClienteRrhh();
  }

  private fallbackOts = [...mockOts];
  private fallbackGuias = [...mockGuias];
  private fallbackIncidencias: Array<{ id: number; guia_id: string; tipo: string; fecha_registro: Date; descripcion: string; evento_tracking_id: number; id_caso_postventa: number | null; resuelta: boolean }> = [];
  private fallbackCompras = [...mockComprasOc];
  /** Solo para lecturas sin base (historial, guía repetida): las actas nunca se guardan en memoria */
  private fallbackRecepciones = [...mockRecepciones];

  // Caches en memoria para acelerar cotizaciones y navegación
  private cacheTransportistas: any[] | null = null;
  private cacheTransportistasExpira = 0;
  private cacheComunas: any[] | null = null;
  private cacheComunasExpira = 0;
  private cacheCoberturas = new Map<string, { data: any; expira: number }>();
  private cacheTarifas = new Map<string, { data: any; expira: number }>();
  private cacheComunasOt = new Map<string, { comuna_id: number; comuna_nombre: string | null }>();

  getFallbackGuias() {
    return this.fallbackGuias;
  }

  /**
   * Obtiene la lista de comunas registradas (con caché en memoria).
   */
  async getComunas() {
    const ahora = Date.now();
    if (this.cacheComunas && this.cacheComunasExpira > ahora) {
      return this.cacheComunas;
    }
    try {
      const resultado = await prisma.log_comuna.findMany({
        include: { region: true },
        orderBy: { nombre: 'asc' },
      });
      this.cacheComunas = resultado;
      this.cacheComunasExpira = ahora + 5 * 60 * 1000;
      return resultado;
    } catch (err) {
      return mockComunas;
    }
  }

  /**
   * Obtiene de forma rápida y optimizada la comuna de destino de una OT para cotización,
   * sin cargar detalles pesados de productos ni guías.
   */
  async getComunaIdDeOt(
    otId: string
  ): Promise<{ existe: boolean; comuna_id: number | null; comuna_nombre: string | null }> {
    if (this.cacheComunasOt.has(otId)) {
      const c = this.cacheComunasOt.get(otId)!;
      return { existe: true, comuna_id: c.comuna_id, comuna_nombre: c.comuna_nombre };
    }
    try {
      const ot = await prisma.log_ot_picking.findUnique({
        where: { id: otId },
        select: {
          id: true,
          direccion: {
            select: {
              comuna_id: true,
              comuna: {
                select: { nombre: true },
              },
            },
          },
        },
      });
      if (!ot) return { existe: false, comuna_id: null, comuna_nombre: null };
      const comunaId = ot.direccion?.comuna_id ?? null;
      const comunaNombre = ot.direccion?.comuna?.nombre ?? null;
      if (comunaId) this.cacheComunasOt.set(otId, { comuna_id: comunaId, comuna_nombre: comunaNombre });
      return { existe: true, comuna_id: comunaId, comuna_nombre: comunaNombre };
    } catch (err) {
      const fb = this.fallbackOts.find((o) => o.id === otId);
      if (!fb) return { existe: false, comuna_id: null, comuna_nombre: null };
      const comunaId = fb.direccion?.comuna_id ?? null;
      const comunaNombre = fb.direccion?.comuna?.nombre ?? null;
      if (comunaId) this.cacheComunasOt.set(otId, { comuna_id: comunaId, comuna_nombre: comunaNombre });
      return { existe: true, comuna_id: comunaId, comuna_nombre: comunaNombre };
    }
  }

  /**
   * Obtiene la lista de órdenes de trabajo disponibles (picking) con datos de cliente y dirección.
   */
  /** OT que todavía no tienen guía (un pedido se despacha en una sola guía). */
  async getPedidosPendientes() {
    try {
      return await prisma.log_ot_picking.findMany({
        where: { guias: { none: {} } },
        include: {
          direccion: {
            include: {
              comuna: {
                include: {
                  region: true,
                },
              },
            },
          },
          detalles: true,
          guias: {
            select: {
              id: true,
              num_seguimiento: true,
              estado_actual: true,
              fecha_emision: true,
            },
          },
        },
        orderBy: {
          fecha_creacion: 'desc',
        },
      });
    } catch (err) {
      // Fallback si la BD no está corriendo en el host local
      const conGuia = new Set(this.fallbackGuias.map((g: any) => g.ot_id));
      return this.fallbackOts.filter((ot) => !conGuia.has(ot.id));
    }
  }

  /**
   * Busca una OT por su identificador único (ej: "OT-4091").
   */
  async getOtById(id: string) {
    try {
      return await prisma.log_ot_picking.findUnique({
        where: { id },
        include: {
          detalles: true,
          direccion: {
            include: {
              comuna: {
                include: {
                  region: true,
                },
              },
            },
          },
          guias: {
            include: {
              transportista: true,
              servicio: true,
              eventos: {
                orderBy: { fecha_hora: 'asc' },
              },
              bultos: true,
            },
          },
        },
      });
    } catch (err) {
      return this.fallbackOts.find((o) => o.id === id) || null;
    }
  }


  /**
   * Verifica si existe cobertura vigente para un servicio y comuna (con caché de alta velocidad).
   */
  async getCoberturaActiva(servicio_id: number, comuna_id: number) {
    const key = `${servicio_id}_${comuna_id}`;
    const ahora = Date.now();
    const enCache = this.cacheCoberturas.get(key);
    if (enCache && enCache.expira > ahora) {
      return enCache.data;
    }

    try {
      const fechaActual = new Date();
      const resultado = await prisma.log_cobertura.findFirst({
        where: {
          servicio_id,
          comuna_id,
          vigente: true,
          vigencia_desde: { lte: fechaActual },
          vigencia_hasta: { gte: fechaActual },
        },
      });
      this.cacheCoberturas.set(key, { data: resultado, expira: ahora + 5 * 60 * 1000 });
      return resultado;
    } catch (err) {
      const match = mockCoberturas.find(
        (c) => c.servicio_id === servicio_id && c.comuna_id === comuna_id
      );
      if (match && match.vigente) {
        return {
          id: match.id,
          servicio_id: match.servicio_id,
          comuna_id: match.comuna_id,
          vigente: true,
          vigencia_desde: new Date(),
          vigencia_hasta: new Date(Date.now() + 86400000 * 365),
        };
      }
      return null;
    }
  }

  /**
   * Obtiene la tarifa configurada para un servicio, comuna y rango de peso (con caché de alta velocidad).
   */
  async getTarifa(servicio_id: number, comuna_id: number, peso_kg: number) {
    const key = `${servicio_id}_${comuna_id}_${peso_kg}`;
    const ahora = Date.now();
    const enCache = this.cacheTarifas.get(key);
    if (enCache && enCache.expira > ahora) {
      return enCache.data;
    }

    try {
      const fechaActual = new Date();
      const resultado = await prisma.log_tarifa.findFirst({
        where: {
          servicio_id,
          comuna_id,
          vigencia_desde: { lte: fechaActual },
          vigencia_hasta: { gte: fechaActual },
          peso_desde_kg: { lte: peso_kg },
        },
        orderBy: {
          peso_hasta_kg: 'desc',
        },
      });
      this.cacheTarifas.set(key, { data: resultado, expira: ahora + 5 * 60 * 1000 });
      return resultado;
    } catch (err) {
      const t = mockTarifas.find(
        (x) => x.servicio_id === servicio_id && x.comuna_id === comuna_id
      );
      return t || null;
    }
  }

  /**
   * Obtiene todos los transportistas activos con sus servicios (cacheados en memoria).
   */
  async getTransportistasActivos() {
    const ahora = Date.now();
    if (this.cacheTransportistas && this.cacheTransportistasExpira > ahora) {
      return this.cacheTransportistas;
    }

    try {
      const resultado = await prisma.log_transportista.findMany({
        where: { activo: true },
        include: {
          servicios: {
            where: { activo: true },
          },
        },
        orderBy: { nombre: 'asc' },
      });
      this.cacheTransportistas = resultado;
      this.cacheTransportistasExpira = ahora + 5 * 60 * 1000;
      return resultado;
    } catch (err) {
      return mockTransportistas.filter((t) => t.activo);
    }
  }

  /**
   * Obtiene datos del transportista por ID (utiliza el catálogo en memoria para evitar round-trips).
   */
  async getTransportistaById(id: number) {
    const activos = await this.getTransportistasActivos();
    const encontrado = activos.find((t: any) => t.id === id);
    if (encontrado) return encontrado;

    try {
      return await prisma.log_transportista.findUnique({
        where: { id },
        include: {
          servicios: {
            where: { activo: true },
          },
        },
      });
    } catch (err) {
      return mockTransportistas.find((t) => t.id === id) || null;
    }
  }

  /**
   * Obtiene datos del servicio por ID.
   */
  async getServicioById(id: number) {
    const transportistas = await this.getTransportistasActivos();
    for (const t of transportistas) {
      const s = (t.servicios || []).find((srv: any) => srv.id === id);
      if (s) {
        return { ...s, transportista: t };
      }
    }

    try {
      return await prisma.log_servicio.findUnique({
        where: { id },
        include: {
          transportista: true,
        },
      });
    } catch (err) {
      return mockServicios.find((s) => s.id === id) || null;
    }
  }

  /**
   * Guía con su OT (y detalle), transportista, servicio, dirección, bultos y eventos.
   */
  async getGuiaById(id: string) {
    try {
      return await prisma.log_guia_despacho.findUnique({ where: { id }, include: INCLUDE_GUIA_COMPLETA });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackGuias.find((g) => g.id === id) || null;
    }
  }

  /** Una derivación por evento fallido, incluso si se repite la petición HTTP. */
  async derivarEntregaFallida(guiaId: string, eventoId: number, descripcion: string) {
    try {
      const existente = await prisma.log_incidencia.findUnique({ where: { evento_tracking_id: eventoId } });
      if (existente) return existente;
      return await prisma.log_incidencia.create({ data: {
        guia_id: guiaId, evento_tracking_id: eventoId,
        tipo: 'ENTREGA_FALLIDA', descripcion,
      } });
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        const existente = await prisma.log_incidencia.findUnique({ where: { evento_tracking_id: eventoId } });
        if (existente) return existente;
      }
      if (!esErrorDeConexion(err)) throw err;
      let incidencia = this.fallbackIncidencias.find((item) => item.evento_tracking_id === eventoId);
      if (!incidencia) {
        incidencia = { id: this.fallbackIncidencias.length + 1, guia_id: guiaId,
          tipo: 'ENTREGA_FALLIDA', fecha_registro: new Date(), descripcion,
          evento_tracking_id: eventoId, id_caso_postventa: null, resuelta: false };
        this.fallbackIncidencias.push(incidencia);
      }
      return incidencia;
    }
  }

  async getIncidencia(id: number) {
    try {
      return await prisma.log_incidencia.findUnique({ where: { id } });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackIncidencias.find((item) => item.id === id) ?? null;
    }
  }

  async vincularCasoPostventa(id: number, casoId: number) {
    try {
      await prisma.log_incidencia.updateMany({
        where: { id, id_caso_postventa: null }, data: { id_caso_postventa: casoId },
      });
      return await prisma.log_incidencia.findUnique({ where: { id } });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      const incidencia = this.fallbackIncidencias.find((item) => item.id === id);
      if (incidencia && incidencia.id_caso_postventa === null) incidencia.id_caso_postventa = casoId;
      return incidencia ?? null;
    }
  }

  /**
   * Guías ya emitidas para una OT (para impedir una segunda guía del mismo pedido).
   */
  async getGuiasPorOt(otId: string): Promise<Array<{ id: string; estado_actual: string }>> {
    try {
      return await prisma.log_guia_despacho.findMany({
        where: { ot_id: otId },
        select: { id: true, estado_actual: true },
        orderBy: { fecha_emision: 'asc' },
      });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackGuias
        .filter((g) => g.ot_id === otId)
        .map((g) => ({ id: g.id, estado_actual: g.estado_actual }));
    }
  }

  /**
   * Emite una nueva Guía de Despacho en una sola transacción Prisma atómica:
   * 1. Inserta `log_guia_despacho` (queda en 'Pendiente de stock')
   * 2. Inserta `log_bulto`
   * 3. Registra el evento inicial en `log_evento_tracking`
   * El egreso de stock lo confirma Inventario por API después de esta transacción.
   */
  async emitirGuiaTransaccional(data: EmisionGuiaData) {
    try {
      return await prisma.$transaction(async (tx: any) => {
        // 1. Crear la Guía de Despacho
        const guiaCreada = await tx.log_guia_despacho.create({
          data: {
            id: data.guia_id,
            ot_id: data.ot_id,
            transportista_id: data.transportista_id,
            servicio_id: data.servicio_id,
            direccion_id: data.direccion_id,
            num_seguimiento: data.num_seguimiento,
            factor_volumetrico_aplicado: data.factor_volumetrico_aplicado,
            peso_real_total_kg: data.peso_real_total_kg,
            peso_volumetrico_total_kg: data.peso_volumetrico_total_kg,
            costo_envio: data.costo_envio,
            estado_actual: data.estado_inicial,
          },
        });

        // 2. Crear los bultos asociados
        for (const b of data.bultos) {
          await tx.log_bulto.create({
            data: {
              guia_id: data.guia_id,
              largo_cm: b.largo_cm,
              alto_cm: b.alto_cm,
              ancho_cm: b.ancho_cm,
              peso_real_kg: b.peso_real_kg,
              peso_volumetrico_kg: b.peso_volumetrico_kg,
            },
          });
        }

        // 3. Registrar el evento inicial en la bitácora de seguimiento
        await tx.log_evento_tracking.create({
          data: {
            guia_id: data.guia_id,
            estado: data.estado_inicial,
            usuario_responsable: data.responsable.nombre,
            id_empleado_responsable: data.responsable.id_empleado,
            observacion: `Guía creada para OT ${data.ot_id} con tracking ${data.num_seguimiento}. Esperando que Inventario confirme el egreso de stock.`,
          },
        });

        // Retornar la guía con todas sus relaciones
        return tx.log_guia_despacho.findUnique({
          where: { id: data.guia_id },
          include: INCLUDE_GUIA_COMPLETA,
        });
      });
    } catch (err) {
      // Solo sin base de datos se trabaja en memoria; un error de datos no debe ocultarse.
      if (!esErrorDeConexion(err)) throw err;

      // Fallback transaccional en memoria
      const transportista = mockTransportistas.find((t) => t.id === data.transportista_id);
      const servicio = mockServicios.find((s) => s.id === data.servicio_id);
      const ot = this.fallbackOts.find((o) => o.id === data.ot_id);
      const direccion = mockDirecciones.find((d) => d.id === data.direccion_id);

      const nuevaGuia: any = {
        id: data.guia_id,
        ot_id: data.ot_id,
        transportista_id: data.transportista_id,
        servicio_id: data.servicio_id,
        direccion_id: data.direccion_id,
        num_seguimiento: data.num_seguimiento,
        factor_volumetrico_aplicado: data.factor_volumetrico_aplicado,
        peso_real_total_kg: data.peso_real_total_kg,
        peso_volumetrico_total_kg: data.peso_volumetrico_total_kg,
        costo_envio: data.costo_envio,
        estado_actual: data.estado_inicial,
        fecha_emision: new Date().toISOString(),
        ot,
        transportista,
        servicio,
        direccion,
        bultos: data.bultos.map((b, idx) => ({ ...b, id: 100 + idx, guia_id: data.guia_id })),
        eventos: [
          {
            id: Date.now(),
            guia_id: data.guia_id,
            estado: data.estado_inicial,
            fecha_hora: new Date().toISOString(),
            usuario_responsable: data.responsable.nombre,
            id_empleado_responsable: data.responsable.id_empleado,
            observacion: `Guía creada para OT ${data.ot_id} con tracking ${data.num_seguimiento}. Esperando que Inventario confirme el egreso de stock.`,
          },
        ],
      };

      this.fallbackGuias.unshift(nuevaGuia);
      return nuevaGuia;
    }
  }

  /**
   * Consulta guías de tracking con soporte de filtros.
   */
  async getTrackingGuias(filtros: FiltrosTracking) {
    try {
      const where: any = {};

      if (filtros.estado && filtros.estado.trim() !== '') {
        where.estado_actual = {
          equals: filtros.estado,
          mode: 'insensitive',
        };
      }

      if (filtros.transportista && filtros.transportista.trim() !== '') {
        where.transportista = {
          nombre: {
            contains: filtros.transportista,
            mode: 'insensitive',
          },
        };
      }

      if (filtros.fecha && filtros.fecha.trim() !== '') {
        const fechaInicio = new Date(filtros.fecha);
        fechaInicio.setHours(0, 0, 0, 0);
        const fechaFin = new Date(filtros.fecha);
        fechaFin.setHours(23, 59, 59, 999);

        where.fecha_emision = {
          gte: fechaInicio,
          lte: fechaFin,
        };
      }

      if (filtros.busqueda && filtros.busqueda.trim() !== '') {
        const q = filtros.busqueda.trim();
        where.OR = [
          { id: { contains: q, mode: 'insensitive' } },
          { num_seguimiento: { contains: q, mode: 'insensitive' } },
          { ot_id: { contains: q, mode: 'insensitive' } },
          {
            ot: {
              cliente_nombre: { contains: q, mode: 'insensitive' },
            },
          },
          {
            direccion: {
              cliente_nombre: { contains: q, mode: 'insensitive' },
            },
          },
        ];
      }

      return await prisma.log_guia_despacho.findMany({
        where,
        include: {
          ot: {
            include: {
              detalles: true,
            },
          },
          transportista: true,
          servicio: true,
          direccion: {
            include: {
              comuna: {
                include: {
                  region: true,
                },
              },
            },
          },
          bultos: true,
          eventos: {
            orderBy: { fecha_hora: 'asc' },
          },
        },
        orderBy: {
          fecha_emision: 'desc',
        },
      });
    } catch (err) {
      // Filtrado en memoria
      return this.fallbackGuias.filter((g) => {
        if (filtros.estado && g.estado_actual.toLowerCase() !== filtros.estado.toLowerCase()) {
          return false;
        }
        if (
          filtros.transportista &&
          !g.transportista?.nombre.toLowerCase().includes(filtros.transportista.toLowerCase())
        ) {
          return false;
        }
        if (filtros.fecha) {
          const gFecha = new Date(g.fecha_emision).toISOString().split('T')[0];
          if (gFecha !== filtros.fecha) return false;
        }
        if (filtros.busqueda) {
          const q = filtros.busqueda.toLowerCase();
          const matchId = g.id.toLowerCase().includes(q);
          const matchTracking = g.num_seguimiento.toLowerCase().includes(q);
          const matchOt = g.ot_id.toLowerCase().includes(q);
          const matchCli = (g.ot?.cliente_nombre || g.direccion?.cliente_nombre || '')
            .toLowerCase()
            .includes(q);
          if (!matchId && !matchTracking && !matchOt && !matchCli) return false;
        }
        return true;
      });
    }
  }

  /**
   * Busca la guía de despacho más reciente por id_pedido (ej. "10294" o "PED-10294"),
   * número de seguimiento (ej. "CHX-774091-CL"), ID de guía (ej. "GD-52301") u OT.
   * Consulta exclusivamente tablas propias del esquema `logistica`.
   */
  async buscarGuiaPorCriterio(criterio: string) {
    const q = criterio.trim();
    if (!q) return null;

    const matchPedido = /^(?:PED-)?(\d+)$/i.exec(q);
    const pedidoId = matchPedido ? Number(matchPedido[1]) : null;

    try {
      const orClauses: Prisma.log_guia_despachoWhereInput[] = [
        { num_seguimiento: { equals: q, mode: 'insensitive' } },
        { id: { equals: q, mode: 'insensitive' } },
        { ot_id: { equals: q, mode: 'insensitive' } },
      ];
      if (pedidoId !== null && Number.isInteger(pedidoId) && pedidoId > 0) {
        orClauses.push({ ot: { id_pedido: pedidoId } });
      }

      return await prisma.log_guia_despacho.findFirst({
        where: { OR: orClauses },
        include: INCLUDE_GUIA_COMPLETA,
        orderBy: { fecha_emision: 'desc' },
      });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;

      const qLower = q.toLowerCase();
      return (
        this.fallbackGuias.find(
          (g) =>
            g.num_seguimiento.toLowerCase() === qLower ||
            g.id.toLowerCase() === qLower ||
            g.ot_id.toLowerCase() === qLower ||
            (pedidoId !== null && g.ot && Number(g.ot.id_pedido) === pedidoId)
        ) || null
      );
    }
  }

  /**
   * Agrega un nuevo evento a la bitácora de seguimiento (append-only)
   * y actualiza el campo denormalizado `estado_actual` en la guía.
   */
  async registrarEventoTracking(
    guia_id: string,
    estado: string,
    responsable: ResponsableEvento,
    observacion: string
  ) {
    try {
      return await prisma.$transaction(async (tx: any) => {
        // 1. Insertar nuevo evento (nombre e id_empleado de quien lo registra)
        const nuevoEvento = await tx.log_evento_tracking.create({
          data: {
            guia_id,
            estado,
            usuario_responsable: responsable.nombre,
            id_empleado_responsable: responsable.id_empleado,
            observacion,
          },
        });

        // 2. Actualizar campo denormalizado en la guía
        const guiaActualizada = await tx.log_guia_despacho.update({
          where: { id: guia_id },
          data: {
            estado_actual: estado,
          },
          include: {
            ot: true,
            transportista: true,
            servicio: true,
            direccion: {
              include: {
                comuna: true,
              },
            },
            bultos: true,
            eventos: {
              orderBy: { fecha_hora: 'asc' },
            },
          },
        });

        return { nuevoEvento, guia: guiaActualizada };
      });
    } catch (err) {
      // Fallback append-only en memoria
      const guia = this.fallbackGuias.find((g) => g.id === guia_id);
      if (!guia) {
        throw new Error(`La guía ${guia_id} no fue encontrada.`);
      }

      const nuevoEvento = {
        id: Date.now(),
        guia_id,
        estado,
        fecha_hora: new Date().toISOString(),
        usuario_responsable: responsable.nombre,
        id_empleado_responsable: responsable.id_empleado,
        observacion,
      };

      if (!guia.eventos) guia.eventos = [];
      guia.eventos.push(nuevoEvento);
      guia.estado_actual = estado;

      return { nuevoEvento, guia };
    }
  }

  /**
   * OC de Compras que admiten recepción en muelle (EMITIDA o CON_PROBLEMAS), más recientes primero.
   * SKU, nombre y peso de cada línea los completa el servicio desde Inventario.
   */
  async getComprasPendientes(): Promise<OrdenCompraCompras[]> {
    try {
      const estados = [...ESTADOS_OC_RECEPCIONABLES];
      return await prisma.$queryRaw<OrdenCompraCompras[]>(Prisma.sql`
        ${SQL_OC_COMPRAS}
        WHERE oc.estado::text IN (${Prisma.join(estados)})
        ORDER BY oc.id_oc DESC`);
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackCompras;
    }
  }

  /**
   * Una OC de Compras por su ID, solo si admite recepciones: la vista no muestra las OC
   * en otros estados (COMPLETADA, CANCELADA, BORRADOR), así que para ellas responde null.
   * Sin base responde con las OC de ejemplo en memoria, salvo con `respaldoEnMemoria: false`:
   * así la lee la recepción en muelle, que no puede validar contra una OC de ejemplo.
   */
  async getCompraById(
    id_oc: number,
    { respaldoEnMemoria = true }: { respaldoEnMemoria?: boolean } = {}
  ): Promise<OrdenCompraCompras | null> {
    try {
      const filas = await prisma.$queryRaw<OrdenCompraCompras[]>(Prisma.sql`
        ${SQL_OC_COMPRAS}
        WHERE oc.id_oc = ${id_oc}`);
      return filas[0] ?? null;
    } catch (err) {
      if (!respaldoEnMemoria || !esErrorDeConexion(err)) throw err;
      return this.fallbackCompras.find((c) => c.id_oc === id_oc) || null;
    }
  }

  /**
   * Empleados activos de RRHH (rrhh.empleado) para elegir al receptor en muelle.
   * Primero los de Logística (rol LOG_* o cargo de Logística), después el resto.
   */
  async getEmpleados(): Promise<EmpleadoSeleccionable[]> {
    try {
      return await this.rrhh.listarEmpleadosSeleccionables();
    } catch (err) {
      if (!esErrorDeConexionRrhh(err)) throw err;
      return EMPLEADOS_FALLBACK;
    }
  }

  /** true si el empleado existe en rrhh.empleado y está activo */
  async existeEmpleado(idEmpleado: number): Promise<boolean> {
    try {
      return await this.rrhh.estaActivo(idEmpleado);
    } catch (err) {
      if (!esErrorDeConexionRrhh(err)) throw err;
      return EMPLEADOS_FALLBACK.some((e) => e.id_empleado === idEmpleado);
    }
  }

  /** true si la guía del proveedor ya se registró para esa OC */
  async existeRecepcion(idOc: number, nroGuiaProveedor: string): Promise<boolean> {
    try {
      const previa = await prisma.log_recepcion.findFirst({
        where: { id_oc: idOc, nro_guia_proveedor: nroGuiaProveedor },
        select: { id: true },
      });
      return previa !== null;
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackRecepciones.some(
        (r: any) => r.id_oc === idOc && r.nro_guia_proveedor === nroGuiaProveedor
      );
    }
  }

  /**
   * Registra el acta de recepción en muelle en una transacción atómica:
   * 1. Inserta `log_recepcion` (con proveedor y guía del proveedor)
   * 2. Inserta `log_recepcion_detalle` con conteo de unidades recibidas vs dañadas y bodega
   * El ingreso de stock lo registra Inventario por API antes de esta transacción.
   * El estado de la OC no se toca: compras.compras_oc es de Compras.
   */
  async registrarRecepcionTransaccional(data: RecepcionData) {
    // Sin respaldo en memoria: si la base no responde el error se propaga y el servicio pide
    // reintentar (Inventario ya registró el ingreso y no lo duplica). Un acta en memoria
    // no la vería Compras y se perdería al reiniciar el servidor.
    return prisma.$transaction(async (tx: any) => {
      // 1. Crear acta de recepción
      const recepcionCreada = await tx.log_recepcion.create({
        data: {
          id_oc: data.id_oc,
          id_proveedor: data.id_proveedor,
          nro_guia_proveedor: data.nro_guia_proveedor,
          id_empleado_receptor: data.id_empleado_receptor,
          estado: data.estado,
          observacion: data.observacion || 'Recepción en muelle conforme',
        },
      });

      // 2. Crear líneas de recepción
      for (const det of data.detalles) {
        await tx.log_recepcion_detalle.create({
          data: {
            recepcion_id: recepcionCreada.id,
            id_producto: det.id_producto,
            id_bodega: det.id_bodega,
            cantidad_esperada: det.cantidad_esperada,
            cantidad_recibida: det.cantidad_recibida,
            cantidad_danada: det.cantidad_danada,
            motivo_dano: det.motivo_dano || null,
          },
        });
      }

      // Retornar la recepción con sus líneas
      return tx.log_recepcion.findUnique({
        where: { id: recepcionCreada.id },
        include: { detalles: true },
      });
    });
  }

  /**
   * Busca si ya existe una OT para un id_pedido de Ventas (fuente de verdad de idempotencia).
   */
  async findOtPorPedidoId(
    idPedido: number
  ): Promise<{ id: string; id_pedido: number; estado: string } | null> {
    return prisma.log_ot_picking.findFirst({
      where: { id_pedido: idPedido },
      select: { id: true, id_pedido: true, estado: true },
    });
  }

  /**
   * Crea de forma atómica e idempotente una dirección y una OT de picking desde un pedido pagado de Ventas.
   * Nunca escribe fuera del esquema `logistica` ni usa respaldo en memoria si cae la BD.
   */
  async crearOtDesdePedidoVentas(
    data: CrearOtDesdePedidoVentasData
  ): Promise<{ creada: boolean; ot: { id: string; id_pedido: number; estado: string } }> {
    try {
      return await prisma.$transaction(async (tx: any) => {
        const existente = await tx.log_ot_picking.findFirst({
          where: { id_pedido: data.id_pedido },
          select: { id: true, id_pedido: true, estado: true },
        });
        if (existente) {
          return { creada: false, ot: existente };
        }

        const direccion = await tx.log_direccion.create({
          data: {
            cliente_id: data.cliente_id,
            cliente_nombre: data.cliente_nombre,
            cliente_rut: data.cliente_rut,
            comuna_id: data.direccion.comuna_id,
            calle: data.direccion.calle,
            numero: data.direccion.numero,
            depto: data.direccion.depto,
            referencia: data.direccion.referencia,
            activa: true,
          },
        });

        const ot = await tx.log_ot_picking.create({
          data: {
            id: data.ot_id,
            id_pedido: data.id_pedido,
            id_operador: data.id_operador,
            nombre_operador: data.nombre_operador,
            estado: data.estado,
            fecha_creacion: data.fecha_creacion ?? new Date(),
            cliente_id: data.cliente_id,
            cliente_nombre: data.cliente_nombre,
            cliente_rut: data.cliente_rut,
            direccion_id: direccion.id,
            detalles: {
              create: data.detalles.map((d) => ({
                id_producto: d.id_producto,
                sku: d.sku,
                nombre_producto: d.nombre_producto,
                cant_solicitada: d.cant_solicitada,
                cant_recolectada: d.cant_recolectada,
              })),
            },
          },
          select: { id: true, id_pedido: true, estado: true },
        });

        return { creada: true, ot };
      });
    } catch (err: any) {
      // Condición de carrera concurrente sobre el mismo ot_id (OT-V-<id_pedido>)
      if (err?.code === 'P2002') {
        const existente = await this.findOtPorPedidoId(data.id_pedido);
        if (existente) return { creada: false, ot: existente };
      }
      throw err;
    }
  }

  /**
   * Consulta el historial de recepciones realizadas en muelle.
   */
  async getHistorialRecepciones() {
    let recepciones;
    try {
      recepciones = await prisma.log_recepcion.findMany({
        include: {
          detalles: true,
        },
        orderBy: { fecha_recepcion: 'desc' },
      });
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return this.fallbackRecepciones;
    }
    const nombres = await this.getNombresMaestros(
      recepciones.map((r) => r.id_empleado_receptor),
      recepciones.map((r) => r.id_proveedor).filter((id): id is number => id !== null)
    );
    return recepciones.map((r) => ({
      ...r,
      nombre_empleado: nombres.empleados.get(r.id_empleado_receptor) ?? null,
      proveedor: r.id_proveedor !== null ? nombres.proveedores.get(r.id_proveedor) ?? null : null,
    }));
  }

  /**
   * Nombres de empleados (rrhh.empleado) y proveedores (compras.compras_proveedor) para mostrar.
   * Si el maestro no está disponible se devuelven vacíos: el historial se muestra igual, sin nombres.
   */
  private async getNombresMaestros(idsEmpleado: number[], idsProveedor: number[]) {
    const empleados = new Map<number, string>();
    const proveedores = new Map<number, string>();
    const unicosEmp = [...new Set(idsEmpleado)];
    const unicosProv = [...new Set(idsProveedor)];
    try {
      if (unicosEmp.length > 0) {
        (await this.rrhh.nombresEmpleados(unicosEmp)).forEach((nombre, id) => empleados.set(id, nombre));
      }
      if (unicosProv.length > 0) {
        const filas = await prisma.$queryRaw<Array<{ id: number; nombre: string }>>(Prisma.sql`
          SELECT p.id_proveedor AS id, p.razon_social::text AS nombre
          FROM compras.compras_proveedor p
          WHERE p.id_proveedor IN (${Prisma.join(unicosProv)})`);
        filas.forEach((f) => proveedores.set(f.id, f.nombre));
      }
    } catch (err) {
      console.warn('[WARN] No se pudieron leer nombres de RRHH o Compras:', (err as Error).message);
    }
    return { empleados, proveedores };
  }

  /**
   * Obtiene los conjuntos de datos del esquema `logistica` requeridos para calcular
   * KPIs operativos y gerenciales (despachos, picking y recepción en muelle).
   */
  async getDatosParaKpis(): Promise<{
    fuente: 'postgresql' | 'fallback';
    guias: any[];
    ots: any[];
    recepciones: any[];
  }> {
    try {
      const [guias, ots, recepciones] = await Promise.all([
        prisma.log_guia_despacho.findMany({
          include: {
            transportista: { select: { id: true, nombre: true } },
            servicio: { select: { id: true, nombre: true, dias_transito_comprometidos: true } },
            direccion: {
              select: {
                comuna: {
                  select: {
                    id: true,
                    nombre: true,
                    region: { select: { id: true, nombre: true } },
                  },
                },
              },
            },
            ot: { select: { id: true, fecha_creacion: true } },
            eventos: {
              select: { estado: true, fecha_hora: true },
              orderBy: { fecha_hora: 'asc' },
            },
            incidencias: {
              select: { id: true, id_caso_postventa: true, resuelta: true },
            },
          },
          orderBy: { fecha_emision: 'desc' },
        }),
        prisma.log_ot_picking.findMany({
          select: {
            id: true,
            estado: true,
            fecha_creacion: true,
            detalles: {
              select: { cant_solicitada: true, cant_recolectada: true },
            },
          },
        }),
        prisma.log_recepcion.findMany({
          select: {
            id: true,
            fecha_recepcion: true,
            estado: true,
            detalles: {
              select: {
                cantidad_esperada: true,
                cantidad_recibida: true,
                cantidad_danada: true,
                motivo_dano: true,
              },
            },
          },
        }),
      ]);

      return { fuente: 'postgresql', guias, ots, recepciones };
    } catch (err) {
      if (!esErrorDeConexion(err)) throw err;
      return {
        fuente: 'fallback',
        guias: this.fallbackGuias,
        ots: this.fallbackOts,
        recepciones: this.fallbackRecepciones,
      };
    }
  }
}
