import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { crearApp } from '../app.js';
import type { ConfigAuth } from '../config/auth.config.js';
import { leerConfigModulos, type ConfigModulos } from '../config/modulos.config.js';
import type { LogisticaController } from '../controllers/logistica.controller.js';
import { ClienteRrhhSimulado } from '../integrations/rrhh/cliente-simulado.js';
import { MENSAJES_MODULO } from './modulo.middleware.js';

const CLAVE_CRM = 'c'.repeat(64);
const CLAVE_COMPRAS = 'k'.repeat(64);
const CONFIG_AUTH: ConfigAuth = {
  modo: 'jwt',
  jwtSecret: 'secreto-de-prueba-compartido-con-rrhh-0123456789',
  jwtExpiresInSeg: 8 * 3600,
  advertencias: [],
};

/** Mensaje de error de una respuesta JSON */
const errorDe = async (res: Response) => ((await res.json()) as { error: string }).error;

const env = (valor?: string) => ({ MODULE_API_KEYS: valor }) as NodeJS.ProcessEnv;

/** Controlador falso: registra la acción y la query, nunca toca la BD */
function controladorFalso(llamadas: { accion: string; query: unknown; modulo?: string }[]): LogisticaController {
  return new Proxy({} as LogisticaController, {
    get: (_obj, accion: string) => (req: any, res: any) => {
      llamadas.push({ accion, query: req.query, modulo: req.moduloLlamador });
      res.json([{ id: 'GD-1', num_seguimiento: 'X' }]);
    },
  });
}

async function levantar(configModulos: ConfigModulos) {
  const llamadas: { accion: string; query: unknown; modulo?: string }[] = [];
  const app = crearApp({
    configAuth: CONFIG_AUTH,
    configModulos,
    clienteRrhh: new ClienteRrhhSimulado(),
    verificarBd: async () => true,
    controller: controladorFalso(llamadas),
    registrarPeticiones: false,
  });
  const server: Server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    llamadas,
    cerrar: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    },
  };
}

// ---------------------------------------------------------------------------
describe('leerConfigModulos (MODULE_API_KEYS)', () => {
  it('vacía, JSON inválido o no objeto: sin claves y con aviso', () => {
    for (const valor of [undefined, '', '   ', '{no es json', '[1,2]', '"texto"']) {
      const config = leerConfigModulos(env(valor));
      assert.equal(config.claves.size, 0, String(valor));
      assert.ok(config.advertencias.length > 0, String(valor));
    }
  });

  it('acepta módulos del ERP con claves de 64 o más caracteres (sin distinguir mayúsculas en el nombre)', () => {
    const config = leerConfigModulos(env(JSON.stringify({ CRM: CLAVE_CRM, compras: CLAVE_COMPRAS })));
    assert.equal(config.claves.get('crm'), CLAVE_CRM);
    assert.equal(config.claves.get('compras'), CLAVE_COMPRAS);
    assert.deepEqual(config.advertencias, []);
  });

  it('ignora claves cortas, no textuales o de módulos desconocidos, y avisa sin mostrar la clave', () => {
    const corta = 'corta-secreta';
    const config = leerConfigModulos(env(JSON.stringify({ crm: corta, ventas: 123, bodega: CLAVE_CRM })));
    assert.equal(config.claves.size, 0);
    assert.equal(config.advertencias.some((a) => a.includes(corta)), false);
    assert.equal(config.advertencias.some((a) => a.includes(CLAVE_CRM)), false);
    assert.ok(config.advertencias.some((a) => a.includes('bodega')));
  });
});

// ---------------------------------------------------------------------------
describe('GET /api/modulos/crm/tracking (clave de servicio, convención de RRHH)', () => {
  let srv: Awaited<ReturnType<typeof levantar>>;
  before(async () => {
    srv = await levantar(leerConfigModulos(env(JSON.stringify({ crm: CLAVE_CRM, compras: CLAVE_COMPRAS }))));
  });
  after(async () => srv.cerrar());

  const pedir = (cabeceras: Record<string, string>, ruta = '/api/modulos/crm/tracking') =>
    fetch(`${srv.url}${ruta}`, { headers: cabeceras });

  it('con la clave del CRM responde el tracking y pasa los filtros', async () => {
    const res = await pedir({ 'X-Caller-Module': 'crm', 'X-Module-API-Key': CLAVE_CRM }, '/api/modulos/crm/tracking?busqueda=GD-1&estado=Entregado');
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), [{ id: 'GD-1', num_seguimiento: 'X' }]);
    const ultima = srv.llamadas.at(-1)!;
    assert.equal(ultima.accion, 'getTracking');
    assert.deepEqual(ultima.query, { busqueda: 'GD-1', estado: 'Entregado' });
    assert.equal(ultima.modulo, 'crm');
  });

  it('el nombre del módulo no distingue mayúsculas', async () => {
    const res = await pedir({ 'X-Caller-Module': ' CRM ', 'X-Module-API-Key': CLAVE_CRM });
    assert.equal(res.status, 200);
  });

  it('sin cabeceras → 401', async () => {
    const res = await pedir({});
    assert.equal(res.status, 401);
    assert.equal((await errorDe(res)), MENSAJES_MODULO.SIN_CABECERAS);
  });

  it('solo una de las dos cabeceras → 401', async () => {
    assert.equal((await pedir({ 'X-Caller-Module': 'crm' })).status, 401);
    assert.equal((await pedir({ 'X-Module-API-Key': CLAVE_CRM })).status, 401);
  });

  it('módulo que no es del ERP → 401', async () => {
    const res = await pedir({ 'X-Caller-Module': 'bodega', 'X-Module-API-Key': CLAVE_CRM });
    assert.equal(res.status, 401);
    assert.equal((await errorDe(res)), MENSAJES_MODULO.MODULO_DESCONOCIDO);
  });

  it('clave incorrecta → 401, sin mostrar la clave', async () => {
    const res = await pedir({ 'X-Caller-Module': 'crm', 'X-Module-API-Key': 'x'.repeat(64) });
    assert.equal(res.status, 401);
    const texto = await res.text();
    assert.equal(texto.includes(CLAVE_CRM), false);
    assert.match(texto, /no es válida/);
  });

  it('la clave de otro módulo no sirve como clave del CRM → 401', async () => {
    const res = await pedir({ 'X-Caller-Module': 'crm', 'X-Module-API-Key': CLAVE_COMPRAS });
    assert.equal(res.status, 401);
  });

  it('otro módulo con su propia clave válida no puede leer la ruta del CRM → 403', async () => {
    const res = await pedir({ 'X-Caller-Module': 'compras', 'X-Module-API-Key': CLAVE_COMPRAS });
    assert.equal(res.status, 403);
    assert.match((await errorDe(res)), /compras no tiene acceso/);
  });

  it('módulo del ERP sin clave configurada en Logística → 503', async () => {
    const res = await pedir({ 'X-Caller-Module': 'ventas', 'X-Module-API-Key': CLAVE_CRM });
    assert.equal(res.status, 503);
  });

  it('las cabeceras de módulo NO abren /api/logistica: sigue pidiendo el login de personas', async () => {
    const res = await pedir({ 'X-Caller-Module': 'crm', 'X-Module-API-Key': CLAVE_CRM }, '/api/logistica/tracking');
    assert.equal(res.status, 401);
  });

  it('otras rutas bajo /api/modulos no existen → 404', async () => {
    const res = await pedir({ 'X-Caller-Module': 'crm', 'X-Module-API-Key': CLAVE_CRM }, '/api/modulos/crm/guias');
    assert.equal(res.status, 404);
  });
});

describe('GET /api/modulos/crm/tracking sin MODULE_API_KEYS', () => {
  let srv: Awaited<ReturnType<typeof levantar>>;
  before(async () => {
    srv = await levantar(leerConfigModulos(env(undefined)));
  });
  after(async () => srv.cerrar());

  it('responde 503 aunque lleguen cabeceras, y no llama al controlador', async () => {
    const res = await fetch(`${srv.url}/api/modulos/crm/tracking`, {
      headers: { 'X-Caller-Module': 'crm', 'X-Module-API-Key': CLAVE_CRM },
    });
    assert.equal(res.status, 503);
    assert.equal((await errorDe(res)), MENSAJES_MODULO.SIN_CONFIGURACION);
    assert.equal(srv.llamadas.length, 0);
  });
});
