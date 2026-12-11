import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { esModuloErp, type ConfigModulos, type ModuloErp } from '../config/modulos.config.js';

declare global {
  namespace Express {
    interface Request {
      /** Módulo del ERP que llamó con una clave de servicio válida (rutas /api/modulos) */
      moduloLlamador?: ModuloErp;
    }
  }
}

export const MENSAJES_MODULO = {
  SIN_CONFIGURACION: 'Las rutas entre módulos no están configuradas en Logística (MODULE_API_KEYS).',
  SIN_CABECERAS: 'Faltan las cabeceras X-Caller-Module y X-Module-API-Key.',
  MODULO_DESCONOCIDO: 'X-Caller-Module no es un módulo del ERP.',
  CLAVE_INVALIDA: 'La clave del módulo no es válida.',
} as const;

/** Compara sin revelar por el tiempo de respuesta cuántos caracteres coinciden */
function mismaClave(recibida: string, esperada: string): boolean {
  const a = createHash('sha256').update(recibida).digest();
  const b = createHash('sha256').update(esperada).digest();
  return timingSafeEqual(a, b);
}

function cabecera(req: Request, nombre: string): string {
  const valor = req.headers[nombre];
  return (Array.isArray(valor) ? valor[0] : valor ?? '').trim();
}

/**
 * Autenticación de servicio entre módulos, con la convención de RRHH:
 * "X-Caller-Module: <modulo>" y "X-Module-API-Key: <clave>".
 * - Sin MODULE_API_KEYS válida, o sin clave para ese módulo → 503.
 * - Sin cabeceras, módulo desconocido o clave incorrecta → 401.
 * - Módulo autenticado pero sin acceso a este recurso → 403.
 * No usa ni crea un usuario de Logística: estas rutas no pasan por el login de personas.
 */
export function crearAutenticarModulo(opciones: {
  config: ConfigModulos;
  /** Módulos que pueden usar la ruta */
  permitidos: readonly ModuloErp[];
}): RequestHandler {
  const { config, permitidos } = opciones;

  return (req: Request, res: Response, next: NextFunction) => {
    if (config.claves.size === 0) {
      return res.status(503).json({ error: MENSAJES_MODULO.SIN_CONFIGURACION });
    }

    const modulo = cabecera(req, 'x-caller-module').toLowerCase();
    const clave = cabecera(req, 'x-module-api-key');
    if (!modulo || !clave) {
      return res.status(401).json({ error: MENSAJES_MODULO.SIN_CABECERAS });
    }
    if (!esModuloErp(modulo)) {
      return res.status(401).json({ error: MENSAJES_MODULO.MODULO_DESCONOCIDO });
    }

    const esperada = config.claves.get(modulo);
    if (!esperada) {
      return res.status(503).json({ error: `Logística no tiene una clave configurada para el módulo ${modulo}.` });
    }
    if (!mismaClave(clave, esperada)) {
      return res.status(401).json({ error: MENSAJES_MODULO.CLAVE_INVALIDA });
    }

    if (!permitidos.includes(modulo)) {
      return res.status(403).json({ error: `El módulo ${modulo} no tiene acceso a este recurso.` });
    }

    req.moduloLlamador = modulo;
    next();
  };
}
