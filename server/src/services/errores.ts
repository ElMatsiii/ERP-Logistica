/**
 * Error de negocio con el código HTTP que debe responder el controlador (422 por defecto).
 * Vive en un archivo propio para que cualquier servicio lo use sin importar logistica.service.ts
 * (y sin crear importaciones circulares entre servicios).
 */
export class ValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode: number = 422) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = statusCode;
  }
}
