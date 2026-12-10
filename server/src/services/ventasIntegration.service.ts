import { LogisticaRepository } from '../repositories/logistica.repository.js';
import { cubicarBultos, calcularCostoEnvio, BultoInput } from '../domain/cubicacion.js';
import { obtenerClienteInventario, type ClienteInventario } from '../integrations/inventario/index.js';

export interface ProductoCotizacionInput {
  id_producto: number;
  cantidad: number;
  peso_unitario_kg?: number;
  largo_cm?: number;
  alto_cm?: number;
  ancho_cm?: number;
}

export interface CotizarEnvioInput {
  comuna_destino: string;
  peso_kg?: number;
  productos?: ProductoCotizacionInput[];
}

export class VentasIntegrationError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'VentasIntegrationError';
    this.statusCode = statusCode;
  }
}

interface DimensionesProducto {
  peso_unitario_kg: number | null;
  largo_cm: number | null;
  alto_cm: number | null;
  ancho_cm: number | null;
}

const TTL_PRODUCTOS_MS = 5 * 60 * 1000;

function normalizarTexto(valor: string): string {
  return valor
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function normalizarClaveEstado(estado: string): string {
  return normalizarTexto(estado).toUpperCase().replace(/\s+/g, '_');
}

function aNumeroPositivoONulo(valor: unknown): number | null {
  if (valor === null || valor === undefined || valor === '') return null;
  const n = Number(valor);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Servicio de consultas de solo lectura que Logística expone para consumo del módulo Ventas / E-commerce.
 *
 * Reglas de aislamiento inter-modular:
 * - Solo consulta tablas propias del esquema `logistica`.
 * - No lee ni modifica tablas de `ecommerce_ventas`, `inventario` ni de ningún otro módulo por SQL.
 * - Si necesita dimensiones o peso de un producto para cotizar, consulta la API REST de Inventario.
 */
export class VentasIntegrationService {
  private repository: LogisticaRepository;
  private inventario: ClienteInventario;
  private cacheProductos = new Map<number, { datos: DimensionesProducto; expira: number }>();

  constructor(repository?: LogisticaRepository, inventario?: ClienteInventario) {
    this.repository = repository || new LogisticaRepository();
    this.inventario = inventario || obtenerClienteInventario();
  }

  /**
   * Lista las comunas registradas en el catálogo de Logística junto a su región.
   */
  async getComunas() {
    const comunas = await this.repository.getComunas();
    return comunas.map((c: any) => ({
      id: c.id,
      nombre: c.nombre,
      region_id: c.region_id,
      region: c.region?.nombre || null,
    }));
  }

  /**
   * Consulta si existe cobertura vigente para una comuna y qué transportistas/servicios la atienden.
   */
  async consultarCobertura(comunaDestino: string) {
    const nombreConsultado = (comunaDestino || '').trim();
    if (!nombreConsultado) {
      throw new VentasIntegrationError('El parámetro comuna es obligatorio.', 400);
    }

    const comuna = await this.buscarComuna(nombreConsultado);
    if (!comuna) {
      return {
        comuna_consultada: nombreConsultado,
        comuna_encontrada: false,
        cobertura_disponible: false,
        servicios_disponibles: [],
      };
    }

    const transportistas = await this.repository.getTransportistasActivos();
    const serviciosDisponibles: Array<{
      transportista_id: number;
      transportista: string;
      servicio_id: number;
      tipo_envio: string;
      dias_entrega_estimados: number;
    }> = [];

    for (const t of transportistas) {
      for (const s of t.servicios || []) {
        const cobertura = await this.repository.getCoberturaActiva(s.id, comuna.id);
        if (cobertura && cobertura.vigente) {
          serviciosDisponibles.push({
            transportista_id: t.id,
            transportista: t.nombre,
            servicio_id: s.id,
            tipo_envio: s.nombre,
            dias_entrega_estimados: s.dias_transito_comprometidos,
          });
        }
      }
    }

    return {
      comuna_consultada: nombreConsultado,
      comuna_encontrada: true,
      comuna_id: comuna.id,
      comuna_nombre: comuna.nombre,
      region: comuna.region?.nombre || null,
      cobertura_disponible: serviciosDisponibles.length > 0,
      servicios_disponibles: serviciosDisponibles,
    };
  }

  /**
   * Calcula opciones de couriers, tarifas y plazos de entrega para el checkout de Ventas.
   * Operación de solo lectura: no crea registros ni modifica tablas.
   */
  async cotizarOpcionesEnvio(input: CotizarEnvioInput) {
    const comunaBuscada = (input.comuna_destino || '').trim();
    if (!comunaBuscada) {
      throw new VentasIntegrationError('El campo comuna_destino es obligatorio.', 400);
    }

    if (input.peso_kg !== undefined && (typeof input.peso_kg !== 'number' || !Number.isFinite(input.peso_kg) || input.peso_kg <= 0)) {
      throw new VentasIntegrationError('El campo peso_kg debe ser un número mayor a 0.', 400);
    }

    if (input.productos !== undefined) {
      if (!Array.isArray(input.productos)) {
        throw new VentasIntegrationError('El campo productos debe ser una lista.', 400);
      }
      for (const p of input.productos) {
        if (!Number.isInteger(Number(p.cantidad)) || Number(p.cantidad) <= 0) {
          throw new VentasIntegrationError('Cada producto debe indicar una cantidad entera mayor a 0.', 400);
        }
      }
    }

    const comuna = await this.buscarComuna(comunaBuscada);
    if (!comuna) {
      return {
        comuna_destino: comunaBuscada,
        cobertura_disponible: false,
        total_bultos: 0,
        peso_cobrado_kg: 0,
        opciones_envio: [],
        mensaje: `No se encontró cobertura registrada para la comuna "${comunaBuscada}".`,
      };
    }

    const bultos = await this.construirBultosParaCotizacion(input);
    const transportistas = await this.repository.getTransportistasActivos();
    const opciones: Array<{
      transportista_id: number;
      transportista: string;
      servicio_id: number;
      tipo_envio: string;
      dias_entrega_estimados: number;
      peso_facturable_kg: number;
      precio_envio: number;
      cobertura: boolean;
    }> = [];

    for (const t of transportistas) {
      const factorVol = t.factor_volumetrico_default || 5000;
      const cub = cubicarBultos(bultos, factorVol);

      for (const s of t.servicios || []) {
        const cobertura = await this.repository.getCoberturaActiva(s.id, comuna.id);
        if (cobertura && cobertura.vigente) {
          const tarifa = await this.repository.getTarifa(s.id, comuna.id, cub.peso_cobrado_total_kg);
          const costo = tarifa
            ? calcularCostoEnvio(cub.peso_cobrado_total_kg, {
                peso_desde_kg: Number(tarifa.peso_desde_kg),
                peso_hasta_kg: Number(tarifa.peso_hasta_kg),
                precio_base: Number(tarifa.precio_base),
                precio_kg_adicional: Number(tarifa.precio_kg_adicional),
              })
            : calcularCostoEnvio(cub.peso_cobrado_total_kg, null);

          opciones.push({
            transportista_id: t.id,
            transportista: t.nombre,
            servicio_id: s.id,
            tipo_envio: s.nombre,
            dias_entrega_estimados: s.dias_transito_comprometidos,
            peso_facturable_kg: cub.peso_cobrado_total_kg,
            precio_envio: costo,
            cobertura: true,
          });
        }
      }
    }

    opciones.sort((a, b) => a.precio_envio - b.precio_envio);

    const pesoBase = opciones[0]?.peso_facturable_kg ?? cubicarBultos(bultos, 5000).peso_cobrado_total_kg;

    return {
      comuna_destino: comuna.nombre,
      cobertura_disponible: opciones.length > 0,
      total_bultos: bultos.length,
      peso_cobrado_kg: pesoBase,
      opciones_envio: opciones,
    };
  }

  /**
   * Consulta el estado de envío, código de seguimiento, tarifa y bitácora de eventos
   * buscando por id_pedido, número de seguimiento, ID de guía u OT.
   * Operación de solo lectura sobre tablas propias del esquema `logistica`.
   */
  async consultarTracking(criterio: string | number) {
    const q = String(criterio).trim();
    if (!q) {
      throw new VentasIntegrationError('Debe especificar un criterio de búsqueda (id_pedido o num_seguimiento).', 400);
    }

    const guia = await this.repository.buscarGuiaPorCriterio(q);

    if (!guia) {
      return {
        encontrado: false,
        criterio: q,
        mensaje: `No se encontró guía de despacho activa para el criterio: ${q}`,
        estado_actual: 'SIN_DESPACHO',
      };
    }

    const claveEstado = normalizarClaveEstado(guia.estado_actual || '');
    const estadoEnvioMap: Record<string, string> = {
      ENTREGADO_CONFORME: 'entregado',
      EN_REPARTO: 'en_reparto',
      EN_TRANSITO: 'en_transito',
      DESPACHADO: 'en_transito',
      PREPARADO: 'en_transito',
      ASIGNADO: 'en_transito',
      RETIRADO: 'en_transito',
      ENTREGA_FALLIDA: 'en_transito',
      DEVUELTO: 'en_transito',
      PENDIENTE_DE_STOCK: 'en_transito',
      ERROR_DE_STOCK: 'en_transito',
    };
    const estadoEnvioVentas = estadoEnvioMap[claveEstado] || 'en_transito';

    const fechaEmision = new Date(guia.fecha_emision);
    const fechaEstimada = new Date(fechaEmision);
    fechaEstimada.setDate(fechaEstimada.getDate() + (guia.servicio?.dias_transito_comprometidos || 2));
    const fechaEstimadaStr = fechaEstimada.toISOString().split('T')[0];

    const eventos = guia.eventos || [];
    const eventoEntrega = eventos.find(
      (e: any) => normalizarClaveEstado(e.estado || '') === 'ENTREGADO_CONFORME'
    );
    const fechaEntrega =
      claveEstado === 'ENTREGADO_CONFORME'
        ? (eventoEntrega?.fecha_hora ? new Date(eventoEntrega.fecha_hora).toISOString() : fechaEmision.toISOString())
        : null;

    const ubicacionDestino = guia.direccion?.comuna?.nombre || 'Centro de Distribución';
    const numeroLimpio =
      guia.direccion?.numero && guia.direccion.numero !== 'S/N' ? guia.direccion.numero : '';
    const direccionDestino = guia.direccion
      ? [
          `${guia.direccion.calle || ''} ${numeroLimpio}`.trim(),
          guia.direccion.comuna?.nombre,
        ]
          .filter(Boolean)
          .join(', ')
      : null;

    return {
      encontrado: true,
      id_pedido: guia.ot?.id_pedido ?? q,
      // Estructura compatible 1:1 con OrderDetailModal.tsx / pedidosApi.ts de Ventas:
      courier: guia.transportista?.nombre || 'Sin asignar',
      numero_seguimiento: guia.num_seguimiento,
      estado_envio: estadoEnvioVentas,
      fecha_despacho: fechaEmision.toISOString(),
      fecha_entrega_estimada: fechaEstimadaStr,
      fecha_entrega: fechaEntrega,
      eventos: eventos.map((e: any) => ({
        fecha: e.fecha_hora,
        descripcion: e.observacion || `Estado: ${e.estado}`,
        ubicacion: ubicacionDestino,
      })),
      // Detalle extendido de Logística:
      codigo_seguimiento: guia.num_seguimiento,
      num_seguimiento: guia.num_seguimiento,
      guia_despacho_id: guia.id,
      transportista: guia.transportista?.nombre || 'Sin asignar',
      tipo_envio: guia.servicio?.nombre || 'Estándar',
      precio_envio: Number(guia.costo_envio),
      estado_actual: guia.estado_actual,
      direccion_destino: direccionDestino,
      historial_eventos: eventos.map((e: any) => ({
        fecha: e.fecha_hora,
        estado: e.estado,
        observacion: e.observacion,
        responsable: e.usuario_responsable,
      })),
    };
  }

  private async buscarComuna(comunaBuscada: string) {
    const comunas = await this.repository.getComunas();
    const objetivo = normalizarTexto(comunaBuscada);

    return (
      comunas.find((c: any) => normalizarTexto(c.nombre) === objetivo) ||
      comunas.find((c: any) => normalizarTexto(c.nombre).includes(objetivo)) ||
      null
    );
  }

  private async construirBultosParaCotizacion(input: CotizarEnvioInput): Promise<BultoInput[]> {
    if (!input.productos || input.productos.length === 0) {
      const pesoEstimado = Math.max(0.5, Number(input.peso_kg || 2.5));
      return [
        {
          largo_cm: 40,
          alto_cm: 30,
          ancho_cm: 20,
          peso_real_kg: pesoEstimado,
        },
      ];
    }

    // Consultar a la API REST de Inventario solo los productos que no traigan peso/medidas explícitas
    const idsPorConsultar = input.productos
      .filter(
        (p) =>
          Number.isInteger(Number(p.id_producto)) &&
          Number(p.id_producto) > 0 &&
          (!aNumeroPositivoONulo(p.peso_unitario_kg) ||
            !aNumeroPositivoONulo(p.largo_cm) ||
            !aNumeroPositivoONulo(p.alto_cm) ||
            !aNumeroPositivoONulo(p.ancho_cm))
      )
      .map((p) => Number(p.id_producto));

    const fichas = await this.obtenerDimensionesDesdeInventario(idsPorConsultar);

    return input.productos.map((p) => {
      const ficha = fichas.get(Number(p.id_producto));
      const pesoUnitario =
        aNumeroPositivoONulo(p.peso_unitario_kg) ?? ficha?.peso_unitario_kg ?? 2.0;
      const largo = aNumeroPositivoONulo(p.largo_cm) ?? ficha?.largo_cm ?? 40;
      const alto = aNumeroPositivoONulo(p.alto_cm) ?? ficha?.alto_cm ?? 30;
      const ancho = aNumeroPositivoONulo(p.ancho_cm) ?? ficha?.ancho_cm ?? 20;

      return {
        largo_cm: largo,
        alto_cm: alto,
        ancho_cm: ancho,
        peso_real_kg: Number(Math.max(0.5, pesoUnitario * Number(p.cantidad)).toFixed(2)),
      };
    });
  }

  private async obtenerDimensionesDesdeInventario(
    ids: number[]
  ): Promise<Map<number, DimensionesProducto>> {
    const fichas = new Map<number, DimensionesProducto>();
    const ahora = Date.now();
    const unicos = [...new Set(ids)];

    const pendientes = unicos.filter((id) => {
      const cacheado = this.cacheProductos.get(id);
      if (cacheado && cacheado.expira > ahora) {
        fichas.set(id, cacheado.datos);
        return false;
      }
      return true;
    });

    if (pendientes.length === 0) return fichas;

    const resultados = await Promise.allSettled(
      pendientes.map((id) => this.inventario.obtenerProducto(id))
    );

    resultados.forEach((resultado, idx) => {
      if (resultado.status === 'fulfilled') {
        const p = resultado.value;
        const datos: DimensionesProducto = {
          peso_unitario_kg: aNumeroPositivoONulo(p.peso_unitario_kg),
          largo_cm: aNumeroPositivoONulo(p.largo_cm),
          alto_cm: aNumeroPositivoONulo(p.alto_cm),
          ancho_cm: aNumeroPositivoONulo(p.ancho_cm),
        };
        const id = pendientes[idx];
        fichas.set(id, datos);
        this.cacheProductos.set(id, { datos, expira: ahora + TTL_PRODUCTOS_MS });
      }
    });

    return fichas;
  }
}
