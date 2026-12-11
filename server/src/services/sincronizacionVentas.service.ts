import { EstadoOT } from '@prisma/client';
import {
  obtenerClienteVentas,
  VentasError,
  type ClienteVentas,
  type PedidoPagadoVentas,
} from '../integrations/ventas/index.js';
import {
  esErrorDeConexion,
  LogisticaRepository,
  type CrearOtDesdePedidoVentasData,
} from '../repositories/logistica.repository.js';
import { ValidationError } from './errores.js';
import { OperadoresService, type OperadorValidado } from './operadores.service.js';

export interface OpcionesSincronizacionVentas {
  /** ISO-8601 opcional para polling incremental (pagado_en >= desde) */
  desde?: string;
  /** ISO-8601 opcional (pagado_en < hasta) */
  hasta?: string;
  /** Si se omite, usa el usuario autenticado si puede operar OTs o el primer operador disponible en RRHH */
  id_operador?: number;
  /** Estado inicial de la OT importada. Por defecto CERRADO (lista para cubicar y despachar). */
  estado_inicial?: 'CERRADO' | 'PENDIENTE';
  /** Usuario autenticado que disparó la sincronización (para intentar asignarlo como operador) */
  usuario_sesion_id_empleado?: number;
}

export interface OtCreadaDesdeVentas {
  ot_id: string;
  id_pedido: number;
  estado: string;
  cliente_nombre: string | null;
  comuna: string;
  total_unidades: number;
  pagado_en: string | null;
}

export interface PedidoOmitidoVentas {
  id_pedido: number;
  ot_id: string;
}

export interface PedidoRechazadoVentas {
  id_pedido: number;
  motivo: string;
}

export interface ResultadoSincronizacionVentas {
  modo_ventas: 'real' | 'simulado';
  consultados: number;
  creadas: OtCreadaDesdeVentas[];
  omitidos_existentes: PedidoOmitidoVentas[];
  rechazados: PedidoRechazadoVentas[];
  operador_asignado: OperadorValidado | null;
  ultimo_pagado_en: string | null;
}

const LIMITE_POR_PAGINA = 200;
const MAX_PAGINAS = 50;

function normalizarTexto(valor: string): string {
  return valor
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function esIsoValido(valor: string): boolean {
  const ms = Date.parse(valor);
  return Number.isFinite(ms);
}

/**
 * Sincroniza pedidos pagados desde la API de Ventas hacia OTs locales en `logistica.log_ot_picking`.
 *
 * Garantías:
 * - Solo lectura contra Ventas vía HTTP REST (nunca SQL cruzado a `ecommerce_ventas`).
 * - Idempotencia estricta por `id_pedido` (no crea OTs duplicadas al repetir barridos).
 * - Valida operador de OT contra RRHH (`OperadoresService.validarOperador` / `listarOperadores`).
 * - Adapta direcciones en texto libre de Ventas (`calle` completo, `numero: null` -> `'S/N'`).
 */
export class SincronizacionVentasService {
  private readonly repository: LogisticaRepository;
  private readonly clienteVentasInjected?: ClienteVentas;
  private readonly operadoresService: OperadoresService;
  private ultimoPagadoEnMemoria: string | null = null;
  private ultimoIntentoAutomaticoMs = 0;
  private enCursoAutomatica: Promise<ResultadoSincronizacionVentas | null> | null = null;

  constructor(
    repository?: LogisticaRepository,
    clienteVentas?: ClienteVentas,
    operadoresService?: OperadoresService
  ) {
    this.repository = repository ?? new LogisticaRepository();
    this.clienteVentasInjected = clienteVentas;
    this.operadoresService = operadoresService ?? new OperadoresService();
  }

  private get ventas(): ClienteVentas {
    return this.clienteVentasInjected ?? obtenerClienteVentas();
  }

  obtenerUltimoPagadoEn(): string | null {
    return this.ultimoPagadoEnMemoria;
  }

  /**
   * Sincronización automática con deduplicación (single-flight) y cooldown corto.
   * Consulta siempre sin filtro `desde` para no omitir pedidos con `pagado_en = null`
   * (la idempotencia por `id_pedido` en `log_ot_picking` impide duplicados).
   */
  async sincronizarAutomatica(opciones: {
    forzar?: boolean;
    cooldownMs?: number;
    usuario_sesion_id_empleado?: number;
  } = {}): Promise<ResultadoSincronizacionVentas | null> {
    const cooldownMs = opciones.cooldownMs ?? 15_000;
    const ahora = Date.now();

    if (this.enCursoAutomatica) {
      return this.enCursoAutomatica;
    }

    if (!opciones.forzar && this.ultimoIntentoAutomaticoMs > 0 && ahora - this.ultimoIntentoAutomaticoMs < cooldownMs) {
      return null;
    }

    const promesa = this.sincronizarPedidosPagados({
      usuario_sesion_id_empleado: opciones.usuario_sesion_id_empleado,
    })
      .then((res) => {
        this.ultimoIntentoAutomaticoMs = Date.now();
        return res;
      })
      .finally(() => {
        this.enCursoAutomatica = null;
      });

    this.enCursoAutomatica = promesa;
    return promesa;
  }

  async sincronizarPedidosPagados(
    opciones: OpcionesSincronizacionVentas = {}
  ): Promise<ResultadoSincronizacionVentas> {
    if (opciones.desde !== undefined && (!opciones.desde.trim() || !esIsoValido(opciones.desde))) {
      throw new ValidationError('El parámetro "desde" debe ser una fecha ISO-8601 válida.', 400);
    }
    if (opciones.hasta !== undefined && (!opciones.hasta.trim() || !esIsoValido(opciones.hasta))) {
      throw new ValidationError('El parámetro "hasta" debe ser una fecha ISO-8601 válida.', 400);
    }
    if (
      opciones.estado_inicial !== undefined &&
      opciones.estado_inicial !== 'CERRADO' &&
      opciones.estado_inicial !== 'PENDIENTE'
    ) {
      throw new ValidationError('estado_inicial debe ser CERRADO o PENDIENTE.', 400);
    }

    // 1. Obtener todos los pedidos pagados desde Ventas (paginado de a 200)
    const pedidos = await this.obtenerTodosLosPedidosPagados(opciones.desde, opciones.hasta);

    const creadas: OtCreadaDesdeVentas[] = [];
    const omitidos_existentes: PedidoOmitidoVentas[] = [];
    const rechazados: PedidoRechazadoVentas[] = [];

    if (pedidos.length === 0) {
      return {
        modo_ventas: this.ventas.modo,
        consultados: 0,
        creadas,
        omitidos_existentes,
        rechazados,
        operador_asignado: null,
        ultimo_pagado_en: this.ultimoPagadoEnMemoria,
      };
    }

    // 2. Resolver comunas registradas en Logística para emparejar nombres sin tildes/mayúsculas
    const comunas = await this.repository.getComunas();
    const mapaComunasExacto = new Map<string, { id: number; nombre: string }>();
    for (const c of comunas as Array<{ id: number; nombre: string }>) {
      mapaComunasExacto.set(normalizarTexto(c.nombre), { id: c.id, nombre: c.nombre });
    }

    // 3. Resolver y validar el operador de OT contra RRHH (solo cuando haya al menos 1 candidato nuevo)
    let operadorResuelto: OperadorValidado | null = null;
    if (opciones.id_operador !== undefined) {
      operadorResuelto = await this.operadoresService.validarOperador(opciones.id_operador);
    }

    const estadoOt: EstadoOT =
      opciones.estado_inicial === 'PENDIENTE' ? EstadoOT.PENDIENTE : EstadoOT.CERRADO;
    let maxPagadoEn: string | null = this.ultimoPagadoEnMemoria;

    // Precarga en lote de OTs existentes (1 sola consulta SQL en vez de N round-trips secuenciales)
    let existentesPorPedido: Map<number, { id: string; id_pedido: number; estado: string }> | null = null;
    if (typeof (this.repository as any).findOtsPorPedidoIds === 'function') {
      const idsValidos = pedidos
        .map((p) => Number(p.id_pedido))
        .filter((id) => Number.isInteger(id) && id > 0);
      try {
        existentesPorPedido = await (this.repository as any).findOtsPorPedidoIds(idsValidos);
      } catch (err) {
        if (esErrorDeConexion(err)) {
          throw new ValidationError(
            'No hay conexión con la base de datos de Logística. Intente sincronizar nuevamente.',
            503
          );
        }
        throw err;
      }
    }

    for (const pedido of pedidos) {
      if (pedido.pagado_en && (!maxPagadoEn || pedido.pagado_en > maxPagadoEn)) {
        maxPagadoEn = pedido.pagado_en;
      }

      if (!Number.isInteger(pedido.id_pedido) || pedido.id_pedido <= 0) {
        rechazados.push({
          id_pedido: Number(pedido.id_pedido) || 0,
          motivo: 'El pedido no trae un id_pedido numérico válido.',
        });
        continue;
      }

      if ((pedido.estado || '').trim().toLowerCase() !== 'pagada') {
        rechazados.push({
          id_pedido: pedido.id_pedido,
          motivo: `El pedido tiene estado "${pedido.estado}" y no "pagada".`,
        });
        continue;
      }

      // Idempotencia rápida antes de validar comuna/operador (usa el lote si está disponible)
      let existente: { id: string; id_pedido: number; estado: string } | null;
      if (existentesPorPedido) {
        existente = existentesPorPedido.get(pedido.id_pedido) ?? null;
      } else {
        try {
          existente = await this.repository.findOtPorPedidoId(pedido.id_pedido);
        } catch (err) {
          if (esErrorDeConexion(err)) {
            throw new ValidationError(
              'No hay conexión con la base de datos de Logística. Intente sincronizar nuevamente.',
              503
            );
          }
          throw err;
        }
      }

      if (existente) {
        omitidos_existentes.push({ id_pedido: pedido.id_pedido, ot_id: existente.id });
        continue;
      }

      // Validar productos del pedido
      const productosValidos = (pedido.productos ?? []).filter(
        (p) =>
          Number.isInteger(Number(p.id_producto)) &&
          Number(p.id_producto) > 0 &&
          Number.isInteger(Number(p.cantidad)) &&
          Number(p.cantidad) > 0
      );

      if (productosValidos.length === 0) {
        rechazados.push({
          id_pedido: pedido.id_pedido,
          motivo: 'El pedido no contiene productos válidos con id_producto y cantidad > 0.',
        });
        continue;
      }

      // Resolver comuna de destino contra log_comuna
      const comunaTexto = pedido.direccion_entrega?.comuna?.trim() || '';
      if (!comunaTexto) {
        rechazados.push({
          id_pedido: pedido.id_pedido,
          motivo: 'El pedido no informa direccion_entrega.comuna.',
        });
        continue;
      }

      const comuna = this.buscarComuna(comunaTexto, mapaComunasExacto, comunas as Array<{ id: number; nombre: string }>);
      if (!comuna) {
        rechazados.push({
          id_pedido: pedido.id_pedido,
          motivo: `La comuna "${comunaTexto}" no está registrada en el catálogo de Logística.`,
        });
        continue;
      }

      // Resolver operador válido en RRHH solo si realmente vamos a crear una OT nueva
      if (!operadorResuelto) {
        operadorResuelto = await this.resolverOperadorDisponible(opciones.usuario_sesion_id_empleado);
      }

      const calle = pedido.direccion_entrega?.calle?.trim() || 'Dirección por confirmar';
      const numero = pedido.direccion_entrega?.numero?.trim() || 'S/N';
      const depto = pedido.direccion_entrega?.depto?.trim() || null;
      const referencia =
        pedido.direccion_entrega?.referencia?.trim() || pedido.observaciones?.trim() || null;

      const fechaCreacion =
        pedido.pagado_en && esIsoValido(pedido.pagado_en)
          ? new Date(pedido.pagado_en)
          : pedido.fecha_pedido && esIsoValido(pedido.fecha_pedido)
            ? new Date(pedido.fecha_pedido)
            : new Date();

      const datosOt: CrearOtDesdePedidoVentasData = {
        ot_id: `OT-V-${pedido.id_pedido}`,
        id_pedido: pedido.id_pedido,
        id_operador: operadorResuelto.id_empleado,
        nombre_operador: operadorResuelto.nombre_operador,
        estado: estadoOt,
        fecha_creacion: fechaCreacion,
        cliente_id: pedido.cliente?.id_cliente ?? 0,
        cliente_nombre: pedido.cliente?.nombre?.trim() || null,
        cliente_rut: pedido.cliente?.rut?.trim() || null,
        direccion: {
          comuna_id: comuna.id,
          calle,
          numero,
          depto,
          referencia,
        },
        detalles: productosValidos.map((p) => {
          const cant = Number(p.cantidad);
          return {
            id_producto: Number(p.id_producto),
            sku: p.sku?.trim() || `PROD-${p.id_producto}`,
            nombre_producto: p.nombre?.trim() || `Producto #${p.id_producto}`,
            cant_solicitada: cant,
            cant_recolectada: estadoOt === EstadoOT.CERRADO ? cant : 0,
          };
        }),
      };

      try {
        const res = await this.repository.crearOtDesdePedidoVentas(datosOt);
        if (res.creada) {
          creadas.push({
            ot_id: res.ot.id,
            id_pedido: res.ot.id_pedido,
            estado: res.ot.estado,
            cliente_nombre: datosOt.cliente_nombre,
            comuna: comuna.nombre,
            total_unidades: datosOt.detalles.reduce((acc, d) => acc + d.cant_solicitada, 0),
            pagado_en: pedido.pagado_en,
          });
        } else {
          omitidos_existentes.push({ id_pedido: pedido.id_pedido, ot_id: res.ot.id });
        }
      } catch (err) {
        if (esErrorDeConexion(err)) {
          throw new ValidationError(
            'No hay conexión con la base de datos de Logística. Intente sincronizar nuevamente.',
            503
          );
        }
        throw err;
      }
    }

    if (maxPagadoEn) {
      this.ultimoPagadoEnMemoria = maxPagadoEn;
    }

    return {
      modo_ventas: this.ventas.modo,
      consultados: pedidos.length,
      creadas,
      omitidos_existentes,
      rechazados,
      operador_asignado: operadorResuelto,
      ultimo_pagado_en: maxPagadoEn,
    };
  }

  private async obtenerTodosLosPedidosPagados(
    desde?: string,
    hasta?: string
  ): Promise<PedidoPagadoVentas[]> {
    const acumulados: PedidoPagadoVentas[] = [];
    let offset = 0;

    for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
      let resp;
      try {
        resp = await this.ventas.listarPedidosPagados({
          estado: 'pagada',
          desde,
          hasta,
          limit: LIMITE_POR_PAGINA,
          offset,
          productos: true,
        });
      } catch (err) {
        if (err instanceof VentasError) {
          if (err.tipo === 'VALIDACION') throw new ValidationError(err.message, 400);
          if (err.tipo === 'NO_AUTORIZADO') throw new ValidationError(err.message, 502);
          throw new ValidationError(err.message, 503);
        }
        throw err;
      }

      if (!resp.pedidos || resp.pedidos.length === 0) break;
      acumulados.push(...resp.pedidos);
      offset += resp.pedidos.length;
      if (offset >= resp.total) break;
    }

    return acumulados;
  }

  private buscarComuna(
    comunaTexto: string,
    mapaExacto: Map<string, { id: number; nombre: string }>,
    todas: Array<{ id: number; nombre: string }>
  ): { id: number; nombre: string } | null {
    const clave = normalizarTexto(comunaTexto);
    const exacta = mapaExacto.get(clave);
    if (exacta) return exacta;
    const parcial = todas.find((c) => normalizarTexto(c.nombre).includes(clave));
    return parcial ? { id: parcial.id, nombre: parcial.nombre } : null;
  }

  private async resolverOperadorDisponible(
    idUsuarioSesion?: number
  ): Promise<OperadorValidado> {
    if (idUsuarioSesion && Number.isInteger(idUsuarioSesion) && idUsuarioSesion > 0) {
      try {
        return await this.operadoresService.validarOperador(idUsuarioSesion);
      } catch (err) {
        // Si el usuario en sesión es p. ej. Administrador global o está ausente, buscamos un operador disponible
        if (!(err instanceof ValidationError) || err.statusCode === 503) {
          throw err;
        }
      }
    }

    const disponibles = await this.operadoresService.listarOperadores({ disponibles: true });
    if (disponibles.length === 0) {
      throw new ValidationError(
        'No hay operadores de despacho disponibles hoy en RRHH para asignar a las nuevas OTs.',
        422
      );
    }

    // Preferir OPERADOR_DESPACHO sobre COORDINADOR_LOGISTICA si hay ambos
    const preferido =
      disponibles.find((o) => o.rol === 'OPERADOR_DESPACHO') ?? disponibles[0];
    return {
      id_empleado: preferido.id_empleado,
      nombre_operador: preferido.nombre,
    };
  }
}
