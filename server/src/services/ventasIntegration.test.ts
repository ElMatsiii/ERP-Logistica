import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  VentasIntegrationService,
  VentasIntegrationError,
} from './ventasIntegration.service.js';
import { createVentasIntegrationRouter } from '../routes/ventasIntegration.routes.js';
import {
  ClienteInventarioSimulado,
  InventarioError,
} from '../integrations/inventario/index.js';
import {
  mockComunas,
  mockTransportistas,
  mockCoberturas,
  mockTarifas,
  mockGuias,
} from '../repositories/fallbackData.js';

class InventarioEspia extends ClienteInventarioSimulado {
  consultas: number[] = [];
  caido = false;

  async obtenerProducto(id: number) {
    this.consultas.push(id);
    if (this.caido) {
      throw new InventarioError({
        tipo: 'TIMEOUT',
        mensaje: 'Inventario no respondió',
        ruta: `/productos/${id}`,
      });
    }
    return super.obtenerProducto(id);
  }
}

function crearRepositorioEnMemoria() {
  return {
    async getComunas() {
      return mockComunas;
    },
    async getTransportistasActivos() {
      return mockTransportistas.filter((t) => t.activo);
    },
    async getCoberturaActiva(servicioId: number, comunaId: number) {
      const match = mockCoberturas.find(
        (c) => c.servicio_id === servicioId && c.comuna_id === comunaId
      );
      return match && match.vigente ? match : null;
    },
    async getTarifa(servicioId: number, comunaId: number) {
      return (
        mockTarifas.find(
          (t) => t.servicio_id === servicioId && t.comuna_id === comunaId
        ) || null
      );
    },
    async buscarGuiaPorCriterio(criterio: string) {
      const q = criterio.trim();
      const matchPedido = /^(?:PED-)?(\d+)$/i.exec(q);
      const pedidoId = matchPedido ? Number(matchPedido[1]) : null;
      const qLower = q.toLowerCase();

      return (
        mockGuias.find(
          (g) =>
            g.num_seguimiento.toLowerCase() === qLower ||
            g.id.toLowerCase() === qLower ||
            g.ot_id.toLowerCase() === qLower ||
            (pedidoId !== null && g.ot && Number(g.ot.id_pedido) === pedidoId)
        ) || null
      );
    },
  } as any;
}

describe('Integración Logística -> Ventas (Endpoints de solo lectura)', () => {
  let inventario: InventarioEspia;
  let service: VentasIntegrationService;

  beforeEach(() => {
    inventario = new InventarioEspia();
    service = new VentasIntegrationService(crearRepositorioEnMemoria(), inventario);
  });

  describe('1. Catálogo de comunas y verificación de cobertura', () => {
    it('lista las comunas registradas con el nombre de su región', async () => {
      const comunas = await service.getComunas();
      assert.ok(comunas.length > 0);
      const laSerena = comunas.find((c: any) => c.nombre === 'La Serena');
      assert.ok(laSerena);
      assert.equal(laSerena.region, 'Coquimbo (IV Región)');
    });

    it('consulta cobertura vigente ignorando mayúsculas y tildes', async () => {
      const res = await service.consultarCobertura('vicuna');
      assert.equal(res.comuna_encontrada, true);
      assert.equal(res.comuna_nombre, 'Vicuña');
      assert.equal(res.cobertura_disponible, true);
      assert.ok(res.servicios_disponibles.length >= 1);
    });

    it('informa cobertura_disponible = false para comuna registrada sin cobertura vigente', async () => {
      const res = await service.consultarCobertura('Andacollo');
      assert.equal(res.comuna_encontrada, true);
      assert.equal(res.cobertura_disponible, false);
      assert.deepEqual(res.servicios_disponibles, []);
    });

    it('informa comuna_encontrada = false si la comuna no existe en el catálogo', async () => {
      const res = await service.consultarCobertura('Punta Arenas');
      assert.equal(res.comuna_encontrada, false);
      assert.equal(res.cobertura_disponible, false);
      assert.deepEqual(res.servicios_disponibles, []);
    });

    it('rechaza consulta de cobertura sin comuna (400)', async () => {
      await assert.rejects(
        service.consultarCobertura('   '),
        (err: any) => err instanceof VentasIntegrationError && err.statusCode === 400
      );
    });
  });

  describe('2. Cotización de envíos para checkout', () => {
    it('retorna opciones de couriers con cobertura ordenadas por precio ascendente', async () => {
      const res = await service.cotizarOpcionesEnvio({
        comuna_destino: 'La Serena',
        peso_kg: 2.0,
      });

      assert.equal(res.comuna_destino, 'La Serena');
      assert.equal(res.cobertura_disponible, true);
      assert.ok(res.opciones_envio.length >= 2);
      for (let i = 1; i < res.opciones_envio.length; i++) {
        assert.ok(res.opciones_envio[i - 1].precio_envio <= res.opciones_envio[i].precio_envio);
      }
    });

    it('obtiene peso y dimensiones desde la API de Inventario y cachea consultas repetidas', async () => {
      // Producto 112 (Titanic) en simulado: 10.2 kg, 70x17x50 -> vol (5000) = 11.9 kg
      const res1 = await service.cotizarOpcionesEnvio({
        comuna_destino: 'La Serena',
        productos: [{ id_producto: 112, cantidad: 1 }],
      });
      const res2 = await service.cotizarOpcionesEnvio({
        comuna_destino: 'La Serena',
        productos: [{ id_producto: 112, cantidad: 1 }],
      });

      assert.equal(res1.cobertura_disponible, true);
      assert.deepEqual(inventario.consultas, [112]);
      const chilexpress = res1.opciones_envio.find((o) => o.transportista === 'Chilexpress');
      assert.ok(chilexpress);
      assert.equal(chilexpress.peso_facturable_kg, 11.9);
      assert.equal(res2.opciones_envio.length, res1.opciones_envio.length);
    });

    it('cotiza con medidas por defecto si Inventario no responde', async () => {
      inventario.caido = true;
      const res = await service.cotizarOpcionesEnvio({
        comuna_destino: 'La Serena',
        productos: [{ id_producto: 112, cantidad: 1 }],
      });

      assert.equal(res.cobertura_disponible, true);
      assert.ok(res.opciones_envio.length > 0);
    });

    it('no inventa cobertura de otra comuna cuando la comuna destino no existe', async () => {
      const res = await service.cotizarOpcionesEnvio({
        comuna_destino: 'Comuna Inexistente',
        peso_kg: 2,
      });

      assert.equal(res.cobertura_disponible, false);
      assert.deepEqual(res.opciones_envio, []);
      assert.equal(res.total_bultos, 0);
    });

    it('valida parámetros obligatorios y cantidades positivas (400)', async () => {
      await assert.rejects(
        service.cotizarOpcionesEnvio({ comuna_destino: '' }),
        (err: any) => err instanceof VentasIntegrationError && err.statusCode === 400
      );
      await assert.rejects(
        service.cotizarOpcionesEnvio({ comuna_destino: 'La Serena', peso_kg: -1 }),
        (err: any) => err instanceof VentasIntegrationError && err.statusCode === 400
      );
      await assert.rejects(
        service.cotizarOpcionesEnvio({
          comuna_destino: 'La Serena',
          productos: [{ id_producto: 112, cantidad: 0 }],
        }),
        (err: any) => err instanceof VentasIntegrationError && err.statusCode === 400
      );
    });
  });

  describe('3. Consulta de tracking en tiempo real', () => {
    it('busca por id_pedido y mapea correctamente "Entregado conforme" a "entregado"', async () => {
      const res = await service.consultarTracking(10294);
      assert.equal(res.encontrado, true);
      if (!res.encontrado) return;

      assert.equal(res.id_pedido, 10294);
      assert.equal(res.numero_seguimiento, 'CHX-774091-CL');
      assert.equal(res.estado_actual, 'Entregado conforme');
      assert.equal(res.estado_envio, 'entregado');
      assert.ok(res.fecha_entrega, 'debe incluir fecha_entrega real cuando está entregado');
      assert.ok(res.eventos.length >= 4);
      assert.equal(res.eventos[0].ubicacion, 'La Serena');
    });

    it('busca por número de seguimiento y retorna fecha_entrega null cuando sigue en tránsito', async () => {
      const res = await service.consultarTracking('STK-884093-CL');
      assert.equal(res.encontrado, true);
      if (!res.encontrado) return;

      assert.equal(res.courier, 'Starken');
      assert.equal(res.estado_actual, 'En tránsito');
      assert.equal(res.estado_envio, 'en_transito');
      assert.equal(res.fecha_entrega, null);
      assert.equal(res.eventos[0].ubicacion, 'Vicuña');
    });

    it('retorna encontrado = false cuando no existe guía para el criterio', async () => {
      const res = await service.consultarTracking('999999');
      assert.equal(res.encontrado, false);
      assert.equal(res.estado_actual, 'SIN_DESPACHO');
    });
  });

  describe('4. Superficie del router (solo lectura para Ventas)', () => {
    it('expone únicamente rutas de consulta y no incluye pedidos-pendientes ni solicitar-despacho', () => {
      const router = createVentasIntegrationRouter();
      const rutas = (router.stack as any[])
        .filter((layer) => layer.route)
        .map((layer) => `${Object.keys(layer.route.methods)[0].toUpperCase()} ${layer.route.path}`)
        .sort();

      assert.deepEqual(rutas, [
        'GET /cobertura',
        'GET /comunas',
        'GET /tracking/:criterio',
        'POST /cotizar-envio',
      ]);
    });
  });
});
