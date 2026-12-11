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

  // Caches en memoria para acelerar cotizaciones y navegación
  private cacheTransportistas: any[] | null = null;
  private cacheTransportistasExpira = 0;
  private cacheComunas: any[] | null = null;
  private cacheComunasExpira = 0;
  private cacheCoberturas = new Map<string, { data: any; expira: number }>();
  private cacheTarifas = new Map<string, { data: any; expira: number }>();
  private cacheComunasOt = new Map<string, { comuna_id: number; comuna_nombre: string | null }>();

  /**
   * Obtiene la lista de comunas registradas (con caché en memoria).
   */
  async getComunas() {
    const ahora = Date.now();
    if (this.cacheComunas && this.cacheComunasExpira > ahora) {
      return this.cacheComunas;
    }
    const resultado = await prisma.log_comuna.findMany({
      include: { region: true },
      orderBy: { nombre: 'asc' },
    });
    this.cacheComunas = resultado;
    this.cacheComunasExpira = ahora + 5 * 60 * 1000;
    return resultado;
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
  }

  /**
   * Órdenes de trabajo pendientes sin guía emitida (un pedido se despacha en una sola guía).
   * Si VENTAS_SOLO_OTS_REALES=true, filtra únicamente OTs importadas desde Ventas (prefijo OT-V-).
   */
  async getPedidosPendientes() {
    const where: Prisma.log_ot_pickingWhereInput = soloOtsDeVentas()
      ? { guias: { none: {} }, id: { startsWith: 'OT-V-' } }
      : { guias: { none: {} } };
    return prisma.log_ot_picking.findMany({
      where,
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
  }

  /**
   * Busca una OT por su identificador único (ej: "OT-V-16").
   */
  async getOtById(id: string) {
    return prisma.log_ot_picking.findUnique({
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
  }

  /**
   * Obtiene todos los transportistas activos con sus servicios (cacheados en memoria).
   */
  async getTransportistasActivos() {
    const ahora = Date.now();
    if (this.cacheTransportistas && this.cacheTransportistasExpira > ahora) {
      return this.cacheTransportistas;
    }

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
      return await prisma.log_incidencia.create({
        data: {
          guia_id: guiaId,
          evento_tracking_id: eventoId,
          tipo: 'ENTREGA_FALLIDA',
          descripcion,
        },
      });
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
    });
  }

  /**
   * Consulta guías de tracking con soporte de filtros.
   */
  async getTrackingGuias(filtros: FiltrosTracking) {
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

    return prisma.log_guia_despacho.findMany({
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
    const recepciones = await prisma.log_recepcion.findMany({
      include: {
        detalles: true,
      },
      orderBy: { fecha_recepcion: 'desc' },
    });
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
    fuente: 'postgresql';
    guias: any[];
    ots: any[];
    recepciones: any[];
  }> {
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
  }
}
