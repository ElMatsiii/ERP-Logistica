import { prisma } from '../lib/prisma.js';
import { obtenerClienteRrhh, type ClienteRrhh, type EmpleadoSeleccionable } from '../integrations/rrhh/index.js';
import { EstadoOT, Prisma } from '@prisma/client';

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
 * Controla si Emisión lista únicamente OTs importadas desde Ventas (prefijo OT-V-).
 * Por defecto es `false` para mantener visibles las OTs existentes en `log_ot_picking`
 * cuando el módulo de Ventas no está levantado. Activar con VENTAS_SOLO_OTS_REALES=true.
 */
export function soloOtsDeVentas(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = env.VENTAS_SOLO_OTS_REALES?.trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'si';
}

/**
 * true si Prisma no pudo llegar a la base (servidor caído, URL mala).
 * Los servicios y controladores usan esta función para responder 503 sin usar datos mock.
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

export class LogisticaRepository {
  /**
   * Lecturas de rrhh.empleado: siempre a través del adaptador (integrations/rrhh), que lee el esquema rrhh real.
   * Se resuelve en el primer uso para que ya esté cargado el .env.
   */
  constructor(private readonly clienteRrhh?: ClienteRrhh) {}

  private get rrhh(): ClienteRrhh {
    return this.clienteRrhh ?? obtenerClienteRrhh();
  }

  // Caches en memoria con single-flight para evitar round-trips redundantes a Neon
  private cacheTransportistas: any[] | null = null;
  private cacheTransportistasExpira = 0;
  private enVueloTransportistas: Promise<any[]> | null = null;
  private cacheComunas: any[] | null = null;
  private cacheComunasExpira = 0;
  private cacheComunasOt = new Map<string, { comuna_id: number; comuna_nombre: string | null }>();

  // Caches operativos cortos (invalidados automáticamente en cada escritura)
  private cacheTrackingGuias: any[] | null = null;
  private cacheTrackingExpira = 0;
  private enVueloTracking: Promise<any[]> | null = null;
  private cacheDatosKpis: { fuente: 'postgresql'; guias: any[]; ots: any[]; recepciones: any[] } | null = null;
  private cacheDatosKpisExpira = 0;
  private enVueloKpis: Promise<{ fuente: 'postgresql'; guias: any[]; ots: any[]; recepciones: any[] }> | null = null;

  /** Invalida los caches operativos tras cualquier escritura en logistica.* */
  invalidarCachesOperativos(): void {
    this.cacheTrackingGuias = null;
    this.cacheTrackingExpira = 0;
    this.cacheDatosKpis = null;
    this.cacheDatosKpisExpira = 0;
  }

  /**
   * Obtiene la lista de comunas registradas (con caché en memoria).
   */
  async getComunas() {
    const ahora = Date.now();
    if (this.cacheComunas && this.cacheComunasExpira > ahora) {
      return this.cacheComunas;
    }
    const filas = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT c.id,
             c.region_id,
             c.nombre,
             json_build_object('id', r.id, 'nombre', r.nombre) AS region
      FROM logistica.log_comuna c
      JOIN logistica.log_region r ON r.id = c.region_id
      ORDER BY c.nombre ASC
    `);
    this.cacheComunas = filas;
    this.cacheComunasExpira = ahora + 5 * 60 * 1000;
    return filas;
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
    const filas = await prisma.$queryRaw<
      Array<{ id: string; comuna_id: number | null; comuna_nombre: string | null }>
    >(Prisma.sql`
      SELECT ot.id,
             d.comuna_id,
             c.nombre AS comuna_nombre
      FROM logistica.log_ot_picking ot
      LEFT JOIN logistica.log_direccion d ON d.id = ot.direccion_id
      LEFT JOIN logistica.log_comuna c ON c.id = d.comuna_id
      WHERE ot.id = ${otId}
      LIMIT 1
    `);
    const ot = filas[0];
    if (!ot) return { existe: false, comuna_id: null, comuna_nombre: null };
    const comunaId = ot.comuna_id ?? null;
    const comunaNombre = ot.comuna_nombre ?? null;
    if (comunaId) this.cacheComunasOt.set(otId, { comuna_id: comunaId, comuna_nombre: comunaNombre });
    return { existe: true, comuna_id: comunaId, comuna_nombre: comunaNombre };
  }

  /**
   * Órdenes de trabajo pendientes sin guía emitida (un pedido se despacha en una sola guía).
   * Si VENTAS_SOLO_OTS_REALES=true, filtra únicamente OTs importadas desde Ventas (prefijo OT-V-).
   * Consolidado en 1 sola consulta SQL (evita 5 round-trips en cascada de Prisma).
   */
  async getPedidosPendientes() {
    const filtroSoloVentas = soloOtsDeVentas()
      ? Prisma.sql`AND ot.id LIKE 'OT-V-%'`
      : Prisma.empty;
    const filas = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT ot.id,
             ot.id_pedido,
             ot.id_operador,
             ot.nombre_operador,
             ot.estado::text AS estado,
             ot.fecha_creacion,
             ot.cliente_id,
             ot.cliente_nombre,
             ot.cliente_rut,
             ot.direccion_id,
             CASE WHEN d.id IS NOT NULL THEN json_build_object(
               'id', d.id,
               'cliente_id', d.cliente_id,
               'cliente_nombre', d.cliente_nombre,
               'cliente_rut', d.cliente_rut,
               'comuna_id', d.comuna_id,
               'calle', d.calle,
               'numero', d.numero,
               'depto', d.depto,
               'referencia', d.referencia,
               'activa', d.activa,
               'comuna', CASE WHEN c.id IS NOT NULL THEN json_build_object(
                 'id', c.id,
                 'region_id', c.region_id,
                 'nombre', c.nombre,
                 'region', CASE WHEN r.id IS NOT NULL THEN json_build_object('id', r.id, 'nombre', r.nombre) ELSE NULL END
               ) ELSE NULL END
             ) ELSE NULL END AS direccion,
             COALESCE(det.detalles, '[]'::json) AS detalles,
             '[]'::json AS guias
      FROM logistica.log_ot_picking ot
      LEFT JOIN logistica.log_direccion d ON d.id = ot.direccion_id
      LEFT JOIN logistica.log_comuna c ON c.id = d.comuna_id
      LEFT JOIN logistica.log_region r ON r.id = c.region_id
      LEFT JOIN LATERAL (
        SELECT json_agg(
                 json_build_object(
                   'id', l.id,
                   'ot_id', l.ot_id,
                   'id_producto', l.id_producto,
                   'sku', l.sku,
                   'nombre_producto', l.nombre_producto,
                   'cant_solicitada', l.cant_solicitada,
                   'cant_recolectada', l.cant_recolectada
                 ) ORDER BY l.id
               ) AS detalles
        FROM logistica.log_ot_picking_detalle l
        WHERE l.ot_id = ot.id
      ) det ON true
      WHERE NOT EXISTS (
        SELECT 1 FROM logistica.log_guia_despacho g WHERE g.ot_id = ot.id
      )
      ${filtroSoloVentas}
      ORDER BY ot.fecha_creacion DESC
    `);

    // Precalentar el mapa de comunas por OT para cotizaciones instantáneas
    for (const ot of filas) {
      const comunaId = ot.direccion?.comuna_id ?? null;
      const comunaNombre = ot.direccion?.comuna?.nombre ?? null;
      if (comunaId) {
        this.cacheComunasOt.set(ot.id, { comuna_id: comunaId, comuna_nombre: comunaNombre });
      }
    }
    return filas;
  }

  /**
   * Busca una OT por su identificador único (ej: "OT-V-16").
   */
  async getOtById(id: string) {
    const ot = await prisma.log_ot_picking.findUnique({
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
    if (ot?.direccion?.comuna_id) {
      this.cacheComunasOt.set(ot.id, {
        comuna_id: ot.direccion.comuna_id,
        comuna_nombre: ot.direccion.comuna?.nombre ?? null,
      });
    }
    return ot;
  }

  /**
   * Verifica si existe cobertura vigente para un servicio y comuna.
   * Resuelve en 0 ms desde el catálogo precargado de transportistas/coberturas (sin round-trip extra).
   */
  async getCoberturaActiva(servicio_id: number, comuna_id: number) {
    const transportistas = await this.getTransportistasActivos();
    for (const t of transportistas) {
      const srv = (t.servicios || []).find((s: any) => s.id === servicio_id);
      if (srv && Array.isArray(srv.coberturas)) {
        const cob = srv.coberturas.find((c: any) => Number(c.comuna_id) === Number(comuna_id) && c.vigente);
        return cob ?? null;
      }
    }
    return null;
  }

  /**
   * Obtiene la tarifa vigente configurada para un servicio, comuna y peso.
   * Resuelve en 0 ms desde el catálogo precargado de transportistas/tarifas (sin round-trip extra).
   */
  async getTarifa(servicio_id: number, comuna_id: number, peso_kg: number) {
    const transportistas = await this.getTransportistasActivos();
    for (const t of transportistas) {
      const srv = (t.servicios || []).find((s: any) => s.id === servicio_id);
      if (srv && Array.isArray(srv.tarifas)) {
        const candidatas = srv.tarifas
          .filter(
            (tar: any) =>
              Number(tar.comuna_id) === Number(comuna_id) &&
              Number(tar.peso_desde_kg) <= Number(peso_kg)
          )
          .sort((a: any, b: any) => Number(b.peso_hasta_kg) - Number(a.peso_hasta_kg));
        return candidatas[0] ?? null;
      }
    }
    return null;
  }

  /**
   * Obtiene todos los transportistas activos con sus servicios, coberturas vigentes y tarifas vigentes
   * en 1 sola consulta SQL (cacheado 5 min en memoria con deduplicación single-flight).
   * Permite que tanto el servidor como el frontend evalúen cobertura y tarifa en 0 ms.
   */
  async getTransportistasActivos() {
    const ahora = Date.now();
    if (this.cacheTransportistas && this.cacheTransportistasExpira > ahora) {
      return this.cacheTransportistas;
    }
    if (this.enVueloTransportistas) {
      return this.enVueloTransportistas;
    }

    const promesa = prisma
      .$queryRaw<any[]>(Prisma.sql`
        SELECT t.id,
               t.rut,
               t.nombre,
               t.contacto_email,
               t.contacto_telefono,
               t.factor_volumetrico_default,
               t.activo,
               COALESCE(srv.servicios, '[]'::json) AS servicios
        FROM logistica.log_transportista t
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', s.id,
                     'transportista_id', s.transportista_id,
                     'nombre', s.nombre,
                     'dias_transito_comprometidos', s.dias_transito_comprometidos,
                     'activo', s.activo,
                     'coberturas', COALESCE((
                       SELECT json_agg(
                                json_build_object(
                                  'id', cob.id,
                                  'servicio_id', cob.servicio_id,
                                  'comuna_id', cob.comuna_id,
                                  'vigente', cob.vigente,
                                  'vigencia_desde', cob.vigencia_desde,
                                  'vigencia_hasta', cob.vigencia_hasta
                                )
                              )
                       FROM logistica.log_cobertura cob
                       WHERE cob.servicio_id = s.id
                         AND cob.vigente = true
                         AND cob.vigencia_desde <= NOW()
                         AND cob.vigencia_hasta >= NOW()
                     ), '[]'::json),
                     'tarifas', COALESCE((
                       SELECT json_agg(
                                json_build_object(
                                  'id', tar.id,
                                  'servicio_id', tar.servicio_id,
                                  'comuna_id', tar.comuna_id,
                                  'peso_desde_kg', tar.peso_desde_kg::float8,
                                  'peso_hasta_kg', tar.peso_hasta_kg::float8,
                                  'precio_base', tar.precio_base::float8,
                                  'precio_kg_adicional', tar.precio_kg_adicional::float8,
                                  'vigencia_desde', tar.vigencia_desde,
                                  'vigencia_hasta', tar.vigencia_hasta
                                ) ORDER BY tar.peso_hasta_kg DESC
                              )
                       FROM logistica.log_tarifa tar
                       WHERE tar.servicio_id = s.id
                         AND tar.vigencia_desde <= NOW()
                         AND tar.vigencia_hasta >= NOW()
                     ), '[]'::json)
                   ) ORDER BY s.id
                 ) AS servicios
          FROM logistica.log_servicio s
          WHERE s.transportista_id = t.id AND s.activo = true
        ) srv ON true
        WHERE t.activo = true
        ORDER BY t.nombre ASC
      `)
      .then((resultado) => {
        this.cacheTransportistas = resultado;
        this.cacheTransportistasExpira = Date.now() + 5 * 60 * 1000;
        return resultado;
      })
      .finally(() => {
        this.enVueloTransportistas = null;
      });

    this.enVueloTransportistas = promesa;
    return promesa;
  }

  /**
   * Obtiene datos del transportista por ID (utiliza el catálogo en memoria para evitar round-trips).
   */
  async getTransportistaById(id: number) {
    const activos = await this.getTransportistasActivos();
    const encontrado = activos.find((t: any) => t.id === id);
    if (encontrado) return encontrado;

    return prisma.log_transportista.findUnique({
      where: { id },
      include: {
        servicios: {
          where: { activo: true },
        },
      },
    });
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

    return prisma.log_servicio.findUnique({
      where: { id },
      include: {
        transportista: true,
      },
    });
  }

  /**
   * Guía con su OT (y detalle), transportista, servicio, dirección, bultos y eventos.
   */
  async getGuiaById(id: string) {
    return prisma.log_guia_despacho.findUnique({ where: { id }, include: INCLUDE_GUIA_COMPLETA });
  }

  /** Una derivación por evento fallido, incluso si se repite la petición HTTP. */
  async derivarEntregaFallida(guiaId: string, eventoId: number, descripcion: string) {
    try {
      const existente = await prisma.log_incidencia.findUnique({ where: { evento_tracking_id: eventoId } });
      if (existente) return existente;
      const creada = await prisma.log_incidencia.create({
        data: {
          guia_id: guiaId,
          evento_tracking_id: eventoId,
          tipo: 'ENTREGA_FALLIDA',
          descripcion,
        },
      });
      this.invalidarCachesOperativos();
      return creada;
    } catch (err) {
      if ((err as { code?: string }).code === 'P2002') {
        const existente = await prisma.log_incidencia.findUnique({ where: { evento_tracking_id: eventoId } });
        if (existente) return existente;
      }
      throw err;
    }
  }

  async getIncidencia(id: number) {
    return prisma.log_incidencia.findUnique({ where: { id } });
  }

  async vincularCasoPostventa(id: number, casoId: number) {
    await prisma.log_incidencia.updateMany({
      where: { id, id_caso_postventa: null },
      data: { id_caso_postventa: casoId },
    });
    this.invalidarCachesOperativos();
    return prisma.log_incidencia.findUnique({ where: { id } });
  }

  /**
   * Guías ya emitidas para una OT (para impedir una segunda guía del mismo pedido).
   */
  async getGuiasPorOt(otId: string): Promise<Array<{ id: string; estado_actual: string }>> {
    return prisma.log_guia_despacho.findMany({
      where: { ot_id: otId },
      select: { id: true, estado_actual: true },
      orderBy: { fecha_emision: 'asc' },
    });
  }

  /**
   * Emite una nueva Guía de Despacho en una sola transacción Prisma atómica:
   * 1. Inserta `log_guia_despacho` (queda en 'Pendiente de stock')
   * 2. Inserta `log_bulto`
   * 3. Registra el evento inicial en `log_evento_tracking`
   * El egreso de stock lo confirma Inventario por API después de esta transacción.
   */
  async emitirGuiaTransaccional(data: EmisionGuiaData) {
    return prisma.$transaction(async (tx: any) => {
      // 1. Crear la Guía de Despacho
      await tx.log_guia_despacho.create({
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
    }).then((res: any) => {
      this.invalidarCachesOperativos();
      return res;
    });
  }

  /**
   * Carga todas las guías de tracking en 1 sola consulta SQL (evita 8 round-trips de Prisma),
   * con caché corta de 20 s en servidor invalidada inmediatamente en cada escritura.
   */
  private async cargarTodasLasGuiasTracking(): Promise<any[]> {
    const ahora = Date.now();
    if (this.cacheTrackingGuias && this.cacheTrackingExpira > ahora) {
      return this.cacheTrackingGuias;
    }
    if (this.enVueloTracking) {
      return this.enVueloTracking;
    }

    const promesa = prisma
      .$queryRaw<any[]>(Prisma.sql`
        SELECT g.id,
               g.ot_id,
               g.transportista_id,
               g.servicio_id,
               g.direccion_id,
               g.num_seguimiento,
               g.factor_volumetrico_aplicado,
               g.peso_real_total_kg::float8 AS peso_real_total_kg,
               g.peso_volumetrico_total_kg::float8 AS peso_volumetrico_total_kg,
               g.costo_envio::float8 AS costo_envio,
               g.estado_actual,
               g.fecha_emision,
               CASE WHEN ot.id IS NOT NULL THEN json_build_object(
                 'id', ot.id,
                 'id_pedido', ot.id_pedido,
                 'id_operador', ot.id_operador,
                 'nombre_operador', ot.nombre_operador,
                 'estado', ot.estado::text,
                 'fecha_creacion', ot.fecha_creacion,
                 'cliente_id', ot.cliente_id,
                 'cliente_nombre', ot.cliente_nombre,
                 'cliente_rut', ot.cliente_rut,
                 'direccion_id', ot.direccion_id,
                 'detalles', COALESCE(det.detalles, '[]'::json)
               ) ELSE NULL END AS ot,
               CASE WHEN t.id IS NOT NULL THEN json_build_object(
                 'id', t.id,
                 'rut', t.rut,
                 'nombre', t.nombre,
                 'contacto_email', t.contacto_email,
                 'contacto_telefono', t.contacto_telefono,
                 'factor_volumetrico_default', t.factor_volumetrico_default,
                 'activo', t.activo
               ) ELSE NULL END AS transportista,
               CASE WHEN s.id IS NOT NULL THEN json_build_object(
                 'id', s.id,
                 'transportista_id', s.transportista_id,
                 'nombre', s.nombre,
                 'dias_transito_comprometidos', s.dias_transito_comprometidos,
                 'activo', s.activo
               ) ELSE NULL END AS servicio,
               CASE WHEN d.id IS NOT NULL THEN json_build_object(
                 'id', d.id,
                 'cliente_id', d.cliente_id,
                 'cliente_nombre', d.cliente_nombre,
                 'cliente_rut', d.cliente_rut,
                 'comuna_id', d.comuna_id,
                 'calle', d.calle,
                 'numero', d.numero,
                 'depto', d.depto,
                 'referencia', d.referencia,
                 'activa', d.activa,
                 'comuna', CASE WHEN c.id IS NOT NULL THEN json_build_object(
                   'id', c.id,
                   'region_id', c.region_id,
                   'nombre', c.nombre,
                   'region', CASE WHEN r.id IS NOT NULL THEN json_build_object('id', r.id, 'nombre', r.nombre) ELSE NULL END
                 ) ELSE NULL END
               ) ELSE NULL END AS direccion,
               COALESCE(bul.bultos, '[]'::json) AS bultos,
               COALESCE(ev.eventos, '[]'::json) AS eventos,
               COALESCE(inc.incidencias, '[]'::json) AS incidencias
        FROM logistica.log_guia_despacho g
        LEFT JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
        LEFT JOIN logistica.log_transportista t ON t.id = g.transportista_id
        LEFT JOIN logistica.log_servicio s ON s.id = g.servicio_id
        LEFT JOIN logistica.log_direccion d ON d.id = g.direccion_id
        LEFT JOIN logistica.log_comuna c ON c.id = d.comuna_id
        LEFT JOIN logistica.log_region r ON r.id = c.region_id
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', l.id,
                     'ot_id', l.ot_id,
                     'id_producto', l.id_producto,
                     'sku', l.sku,
                     'nombre_producto', l.nombre_producto,
                     'cant_solicitada', l.cant_solicitada,
                     'cant_recolectada', l.cant_recolectada
                   ) ORDER BY l.id
                 ) AS detalles
          FROM logistica.log_ot_picking_detalle l
          WHERE l.ot_id = g.ot_id
        ) det ON true
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', b.id,
                     'guia_id', b.guia_id,
                     'largo_cm', b.largo_cm::float8,
                     'alto_cm', b.alto_cm::float8,
                     'ancho_cm', b.ancho_cm::float8,
                     'peso_real_kg', b.peso_real_kg::float8,
                     'peso_volumetrico_kg', b.peso_volumetrico_kg::float8
                   ) ORDER BY b.id
                 ) AS bultos
          FROM logistica.log_bulto b
          WHERE b.guia_id = g.id
        ) bul ON true
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', e.id,
                     'guia_id', e.guia_id,
                     'estado', e.estado,
                     'fecha_hora', e.fecha_hora,
                     'usuario_responsable', e.usuario_responsable,
                     'observacion', e.observacion,
                     'id_empleado_responsable', e.id_empleado_responsable
                   ) ORDER BY e.fecha_hora ASC
                 ) AS eventos
          FROM logistica.log_evento_tracking e
          WHERE e.guia_id = g.id
        ) ev ON true
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', i.id,
                     'guia_id', i.guia_id,
                     'tipo', i.tipo,
                     'descripcion', i.descripcion,
                     'evento_tracking_id', i.evento_tracking_id,
                     'id_caso_postventa', i.id_caso_postventa,
                     'fecha_registro', i.fecha_registro
                   ) ORDER BY i.id DESC
                 ) AS incidencias
          FROM logistica.log_incidencia i
          WHERE i.guia_id = g.id
        ) inc ON true
        ORDER BY g.fecha_emision DESC
      `)
      .then((filas) => {
        this.cacheTrackingGuias = filas;
        this.cacheTrackingExpira = Date.now() + 20 * 1000;
        return filas;
      })
      .finally(() => {
        this.enVueloTracking = null;
      });

    this.enVueloTracking = promesa;
    return promesa;
  }

  /**
   * Consulta guías de tracking con soporte de filtros (filtradas en < 1 ms desde la lectura consolidada).
   */
  async getTrackingGuias(filtros: FiltrosTracking) {
    const todas = await this.cargarTodasLasGuiasTracking();

    const estado = filtros.estado?.trim().toLowerCase() || '';
    const transportista = filtros.transportista?.trim().toLowerCase() || '';
    const fecha = filtros.fecha?.trim() || '';
    const q = filtros.busqueda?.trim().toLowerCase() || '';

    if (!estado && !transportista && !fecha && !q) {
      return todas;
    }

    return todas.filter((g) => {
      if (estado && String(g.estado_actual ?? '').toLowerCase() !== estado) {
        return false;
      }
      if (transportista && !String(g.transportista?.nombre ?? '').toLowerCase().includes(transportista)) {
        return false;
      }
      if (fecha) {
        const emision = g.fecha_emision ? new Date(g.fecha_emision) : null;
        if (!emision || Number.isNaN(emision.getTime())) return false;
        const yyyy = emision.getFullYear();
        const mm = String(emision.getMonth() + 1).padStart(2, '0');
        const dd = String(emision.getDate()).padStart(2, '0');
        if (`${yyyy}-${mm}-${dd}` !== fecha) return false;
      }
      if (q) {
        const hit =
          String(g.id ?? '').toLowerCase().includes(q) ||
          String(g.num_seguimiento ?? '').toLowerCase().includes(q) ||
          String(g.ot_id ?? '').toLowerCase().includes(q) ||
          String(g.ot?.cliente_nombre ?? '').toLowerCase().includes(q) ||
          String(g.direccion?.cliente_nombre ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }

  /**
   * Busca la guía de despacho más reciente por id_pedido (ej. "16" o "PED-16"),
   * número de seguimiento (ej. "CHX-774091-CL"), ID de guía (ej. "GD-52301") u OT.
   * Consulta exclusivamente tablas propias del esquema `logistica`.
   */
  async buscarGuiaPorCriterio(criterio: string) {
    const q = criterio.trim();
    if (!q) return null;

    const matchPedido = /^(?:PED-)?(\d+)$/i.exec(q);
    const pedidoId = matchPedido ? Number(matchPedido[1]) : null;

    const orClauses: Prisma.log_guia_despachoWhereInput[] = [
      { num_seguimiento: { equals: q, mode: 'insensitive' } },
      { id: { equals: q, mode: 'insensitive' } },
      { ot_id: { equals: q, mode: 'insensitive' } },
    ];
    if (pedidoId !== null && Number.isInteger(pedidoId) && pedidoId > 0) {
      orClauses.push({ ot: { id_pedido: pedidoId } });
    }

    return prisma.log_guia_despacho.findFirst({
      where: { OR: orClauses },
      include: INCLUDE_GUIA_COMPLETA,
      orderBy: { fecha_emision: 'desc' },
    });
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
    return prisma.$transaction(async (tx: any) => {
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
    }).then((res: any) => {
      this.invalidarCachesOperativos();
      return res;
    });
  }

  /**
   * OC de Compras que admiten recepción en muelle (EMITIDA o CON_PROBLEMAS), más recientes primero.
   * SKU, nombre y peso de cada línea los completa el servicio desde Inventario.
   */
  async getComprasPendientes(): Promise<OrdenCompraCompras[]> {
    const estados = [...ESTADOS_OC_RECEPCIONABLES];
    return prisma.$queryRaw<OrdenCompraCompras[]>(Prisma.sql`
      ${SQL_OC_COMPRAS}
      WHERE oc.estado::text IN (${Prisma.join(estados)})
      ORDER BY oc.id_oc DESC`);
  }

  /**
   * Una OC de Compras por su ID, solo si admite recepciones: la vista no muestra las OC
   * en otros estados (COMPLETADA, CANCELADA, BORRADOR), así que para ellas responde null.
   */
  async getCompraById(
    id_oc: number,
    _opciones?: { respaldoEnMemoria?: boolean }
  ): Promise<OrdenCompraCompras | null> {
    const filas = await prisma.$queryRaw<OrdenCompraCompras[]>(Prisma.sql`
      ${SQL_OC_COMPRAS}
      WHERE oc.id_oc = ${id_oc}`);
    return filas[0] ?? null;
  }

  /**
   * Empleados activos de RRHH (rrhh.empleado) para elegir al receptor en muelle.
   * Primero los de Logística (rol LOG_* o cargo de Logística), después el resto.
   */
  async getEmpleados(): Promise<EmpleadoSeleccionable[]> {
    return this.rrhh.listarEmpleadosSeleccionables();
  }

  /** true si el empleado existe en rrhh.empleado y está activo */
  async existeEmpleado(idEmpleado: number): Promise<boolean> {
    return this.rrhh.estaActivo(idEmpleado);
  }

  /** true si la guía del proveedor ya se registró para esa OC */
  async existeRecepcion(idOc: number, nroGuiaProveedor: string): Promise<boolean> {
    const previa = await prisma.log_recepcion.findFirst({
      where: { id_oc: idOc, nro_guia_proveedor: nroGuiaProveedor },
      select: { id: true },
    });
    return previa !== null;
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
    }).then((res: any) => {
      this.invalidarCachesOperativos();
      return res;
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
   * Busca en lote todas las OTs existentes para una lista de id_pedido (1 sola consulta SQL).
   */
  async findOtsPorPedidoIds(
    idsPedido: number[]
  ): Promise<Map<number, { id: string; id_pedido: number; estado: string }>> {
    const unicos = [...new Set(idsPedido.filter((id) => Number.isInteger(id) && id > 0))];
    const mapa = new Map<number, { id: string; id_pedido: number; estado: string }>();
    if (unicos.length === 0) return mapa;
    const filas = await prisma.log_ot_picking.findMany({
      where: { id_pedido: { in: unicos } },
      select: { id: true, id_pedido: true, estado: true },
    });
    for (const f of filas) {
      if (!mapa.has(f.id_pedido)) {
        mapa.set(f.id_pedido, f);
      }
    }
    return mapa;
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
      }).then((res: any) => {
        if (res?.creada) this.invalidarCachesOperativos();
        return res;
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
   * Consulta el historial de recepciones realizadas en muelle en 1 consulta SQL (+ nombres de RRHH).
   */
  async getHistorialRecepciones() {
    const recepciones = await prisma.$queryRaw<any[]>(Prisma.sql`
      SELECT rec.id,
             rec.id_oc,
             rec.id_proveedor,
             rec.nro_guia_proveedor,
             rec.id_empleado_receptor,
             rec.fecha_recepcion,
             rec.estado,
             rec.observacion,
             prov.razon_social::text AS proveedor,
             COALESCE(det.detalles, '[]'::json) AS detalles
      FROM logistica.log_recepcion rec
      LEFT JOIN compras.compras_proveedor prov ON prov.id_proveedor = rec.id_proveedor
      LEFT JOIN LATERAL (
        SELECT json_agg(
                 json_build_object(
                   'id', d.id,
                   'recepcion_id', d.recepcion_id,
                   'id_producto', d.id_producto,
                   'id_bodega', d.id_bodega,
                   'cantidad_esperada', d.cantidad_esperada,
                   'cantidad_recibida', d.cantidad_recibida,
                   'cantidad_danada', d.cantidad_danada,
                   'motivo_dano', d.motivo_dano
                 ) ORDER BY d.id
               ) AS detalles
        FROM logistica.log_recepcion_detalle d
        WHERE d.recepcion_id = rec.id
      ) det ON true
      ORDER BY rec.fecha_recepcion DESC
    `);

    const idsEmp = [...new Set(recepciones.map((r) => Number(r.id_empleado_receptor)).filter((id) => id > 0))];
    const nombresEmp = new Map<number, string>();
    if (idsEmp.length > 0) {
      try {
        (await this.rrhh.nombresEmpleados(idsEmp)).forEach((nombre, id) => nombresEmp.set(id, nombre));
      } catch (err) {
        console.warn('[WARN] No se pudieron leer nombres de RRHH:', (err as Error).message);
      }
    }

    return recepciones.map((r) => ({
      ...r,
      nombre_empleado: nombresEmp.get(Number(r.id_empleado_receptor)) ?? null,
      proveedor: r.proveedor ?? null,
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
      const [resEmp, resProv] = await Promise.all([
        unicosEmp.length > 0 ? this.rrhh.nombresEmpleados(unicosEmp) : Promise.resolve(new Map<number, string>()),
        unicosProv.length > 0
          ? prisma.$queryRaw<Array<{ id: number; nombre: string }>>(Prisma.sql`
              SELECT p.id_proveedor AS id, p.razon_social::text AS nombre
              FROM compras.compras_proveedor p
              WHERE p.id_proveedor IN (${Prisma.join(unicosProv)})`)
          : Promise.resolve([]),
      ]);
      resEmp.forEach((nombre, id) => empleados.set(id, nombre));
      resProv.forEach((f) => proveedores.set(f.id, f.nombre));
    } catch (err) {
      console.warn('[WARN] No se pudieron leer nombres de RRHH o Compras:', (err as Error).message);
    }
    return { empleados, proveedores };
  }

  /**
   * Obtiene los conjuntos de datos del esquema `logistica` requeridos para calcular
   * KPIs operativos y gerenciales en 1 sola ola paralela SQL (3 queries simultáneas en lugar de 11 en cascada),
   * con caché de 30 s en servidor invalidada automáticamente en cada escritura.
   */
  async getDatosParaKpis(): Promise<{
    fuente: 'postgresql';
    guias: any[];
    ots: any[];
    recepciones: any[];
  }> {
    const ahora = Date.now();
    if (this.cacheDatosKpis && this.cacheDatosKpisExpira > ahora) {
      return this.cacheDatosKpis;
    }
    if (this.enVueloKpis) {
      return this.enVueloKpis;
    }

    const promesa = Promise.all([
      prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT g.id,
               g.ot_id,
               g.transportista_id,
               g.servicio_id,
               g.num_seguimiento,
               g.peso_real_total_kg::float8 AS peso_real_total_kg,
               g.peso_volumetrico_total_kg::float8 AS peso_volumetrico_total_kg,
               g.costo_envio::float8 AS costo_envio,
               g.estado_actual,
               g.fecha_emision,
               CASE WHEN t.id IS NOT NULL THEN json_build_object('id', t.id, 'nombre', t.nombre) ELSE NULL END AS transportista,
               CASE WHEN s.id IS NOT NULL THEN json_build_object(
                 'id', s.id,
                 'nombre', s.nombre,
                 'dias_transito_comprometidos', s.dias_transito_comprometidos
               ) ELSE NULL END AS servicio,
               CASE WHEN c.id IS NOT NULL THEN json_build_object(
                 'comuna', json_build_object(
                   'id', c.id,
                   'nombre', c.nombre,
                   'region', CASE WHEN r.id IS NOT NULL THEN json_build_object('id', r.id, 'nombre', r.nombre) ELSE NULL END
                 )
               ) ELSE NULL END AS direccion,
               CASE WHEN ot.id IS NOT NULL THEN json_build_object('id', ot.id, 'fecha_creacion', ot.fecha_creacion) ELSE NULL END AS ot,
               COALESCE(ev.eventos, '[]'::json) AS eventos,
               COALESCE(inc.incidencias, '[]'::json) AS incidencias
        FROM logistica.log_guia_despacho g
        LEFT JOIN logistica.log_transportista t ON t.id = g.transportista_id
        LEFT JOIN logistica.log_servicio s ON s.id = g.servicio_id
        LEFT JOIN logistica.log_direccion d ON d.id = g.direccion_id
        LEFT JOIN logistica.log_comuna c ON c.id = d.comuna_id
        LEFT JOIN logistica.log_region r ON r.id = c.region_id
        LEFT JOIN logistica.log_ot_picking ot ON ot.id = g.ot_id
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object('estado', e.estado, 'fecha_hora', e.fecha_hora)
                   ORDER BY e.fecha_hora ASC
                 ) AS eventos
          FROM logistica.log_evento_tracking e
          WHERE e.guia_id = g.id
        ) ev ON true
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'id', i.id,
                     'id_caso_postventa', i.id_caso_postventa,
                     'resuelta', i.resuelta
                   )
                 ) AS incidencias
          FROM logistica.log_incidencia i
          WHERE i.guia_id = g.id
        ) inc ON true
        ORDER BY g.fecha_emision DESC
      `),
      prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT ot.id,
               ot.estado::text AS estado,
               ot.fecha_creacion,
               COALESCE(det.detalles, '[]'::json) AS detalles
        FROM logistica.log_ot_picking ot
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'cant_solicitada', d.cant_solicitada,
                     'cant_recolectada', d.cant_recolectada
                   )
                 ) AS detalles
          FROM logistica.log_ot_picking_detalle d
          WHERE d.ot_id = ot.id
        ) det ON true
      `),
      prisma.$queryRaw<any[]>(Prisma.sql`
        SELECT rec.id,
               rec.fecha_recepcion,
               rec.estado,
               COALESCE(det.detalles, '[]'::json) AS detalles
        FROM logistica.log_recepcion rec
        LEFT JOIN LATERAL (
          SELECT json_agg(
                   json_build_object(
                     'cantidad_esperada', d.cantidad_esperada,
                     'cantidad_recibida', d.cantidad_recibida,
                     'cantidad_danada', d.cantidad_danada,
                     'motivo_dano', d.motivo_dano
                   )
                 ) AS detalles
          FROM logistica.log_recepcion_detalle d
          WHERE d.recepcion_id = rec.id
        ) det ON true
      `),
    ])
      .then(([guias, ots, recepciones]) => {
        const res = { fuente: 'postgresql' as const, guias, ots, recepciones };
        this.cacheDatosKpis = res;
        this.cacheDatosKpisExpira = Date.now() + 30 * 1000;
        return res;
      })
      .finally(() => {
        this.enVueloKpis = null;
      });

    this.enVueloKpis = promesa;
    return promesa;
  }
}
