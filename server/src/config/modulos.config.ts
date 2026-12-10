/**
 * Claves de servicio de los módulos que llaman a Logística (MODULE_API_KEYS).
 *
 * Misma convención que documentó RRHH para todo el ERP (Lesgo-RRHH, docs/APIS_MODULOS.md):
 * un JSON con una clave privada por módulo, de al menos 64 caracteres, por ejemplo
 *   MODULE_API_KEYS='{"crm":"<CLAVE_PRIVADA_DEL_CRM>"}'
 * El módulo llamador envía "X-Caller-Module: crm" y "X-Module-API-Key: <clave>".
 *
 * Una configuración ausente o inválida no detiene el servidor: las rutas entre módulos responden 503
 * y el resto de Logística funciona igual. Los avisos nunca incluyen las claves.
 */

/** Módulos del ERP que pueden identificarse con X-Caller-Module (los mismos que acepta RRHH) */
export const MODULOS_ERP = [
  'compras',
  'inventario',
  'ventas',
  'crm',
  'rrhh',
  'logistica',
  'finanzas',
  'postventa',
] as const;

export type ModuloErp = (typeof MODULOS_ERP)[number];

/** Largo mínimo de cada clave (el mismo que exige RRHH; `openssl rand -hex 32` genera 64) */
export const LARGO_MINIMO_CLAVE_MODULO = 64;

export interface ConfigModulos {
  /** Clave privada por módulo llamador. Vacío = rutas entre módulos deshabilitadas (503). */
  claves: ReadonlyMap<ModuloErp, string>;
  /** Avisos no fatales para mostrar al arrancar */
  advertencias: string[];
}

export function esModuloErp(valor: string): valor is ModuloErp {
  return (MODULOS_ERP as readonly string[]).includes(valor);
}

export function leerConfigModulos(env: NodeJS.ProcessEnv = process.env): ConfigModulos {
  const claves = new Map<ModuloErp, string>();
  const advertencias: string[] = [];
  const crudo = env.MODULE_API_KEYS?.trim() ?? '';

  if (!crudo) {
    advertencias.push('MODULE_API_KEYS vacía: las rutas entre módulos (/api/modulos) responden 503.');
    return { claves, advertencias };
  }

  let objeto: unknown;
  try {
    objeto = JSON.parse(crudo);
  } catch {
    advertencias.push('MODULE_API_KEYS no es un JSON válido: las rutas entre módulos responden 503.');
    return { claves, advertencias };
  }

  if (!objeto || typeof objeto !== 'object' || Array.isArray(objeto)) {
    advertencias.push('MODULE_API_KEYS debe ser un objeto {"modulo":"clave"}: las rutas entre módulos responden 503.');
    return { claves, advertencias };
  }

  for (const [nombre, valor] of Object.entries(objeto as Record<string, unknown>)) {
    const modulo = nombre.trim().toLowerCase();
    if (!esModuloErp(modulo)) {
      advertencias.push(`MODULE_API_KEYS: "${nombre}" no es un módulo del ERP; se ignora.`);
      continue;
    }
    if (typeof valor !== 'string' || valor.trim().length < LARGO_MINIMO_CLAVE_MODULO) {
      advertencias.push(
        `MODULE_API_KEYS: la clave de "${modulo}" debe tener al menos ${LARGO_MINIMO_CLAVE_MODULO} caracteres; se ignora.`
      );
      continue;
    }
    claves.set(modulo, valor.trim());
  }

  if (claves.size === 0) {
    advertencias.push('MODULE_API_KEYS no tiene ninguna clave válida: las rutas entre módulos responden 503.');
  }
  return { claves, advertencias };
}
