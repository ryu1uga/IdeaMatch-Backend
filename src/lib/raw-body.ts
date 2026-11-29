declare global {
  namespace Express {
    interface Request {
      /** Cuerpo sin procesar; solo se guarda en /api/webhooks para verificar la firma */
      rawBody?: Buffer;
    }
  }
}

export {};
