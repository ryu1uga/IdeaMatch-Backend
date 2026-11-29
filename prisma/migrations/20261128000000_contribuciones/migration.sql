-- =============================================================================
--  HU41-HU43: herramientas vinculadas y contribuciones externas
--  Se puede ejecutar más de una vez (IF NOT EXISTS).
-- =============================================================================

ALTER TABLE "entrega_proyecto" ADD COLUMN IF NOT EXISTS "secreto" VARCHAR(80);

CREATE TABLE IF NOT EXISTS "contribucion" (
    "id" BIGSERIAL NOT NULL,
    "proyecto_id" BIGINT NOT NULL,
    "entrega_id" BIGINT,
    "colaborador_id" BIGINT,
    "plataforma" VARCHAR(20) NOT NULL,
    "resumen" VARCHAR(300) NOT NULL,
    "url" VARCHAR(500),
    "actor_email" VARCHAR(255),
    "actor_nombre" VARCHAR(120),
    "estado" VARCHAR(20) NOT NULL DEFAULT 'Pendiente',
    "evento_externo_id" VARCHAR(200),
    "fecha_recepcion" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "fecha_revision" TIMESTAMPTZ,

    CONSTRAINT "contribucion_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "contribucion_plataforma_ck" CHECK ("plataforma" IN ('GitHub','Figma','Trello')),
    CONSTRAINT "contribucion_estado_ck" CHECK ("estado" IN ('Pendiente','Validada','Rechazada','No_Asociada')),
    CONSTRAINT "contribucion_proyecto_id_fkey" FOREIGN KEY ("proyecto_id") REFERENCES "proyecto"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "contribucion_entrega_id_fkey" FOREIGN KEY ("entrega_id") REFERENCES "entrega_proyecto"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "contribucion_colaborador_id_fkey" FOREIGN KEY ("colaborador_id") REFERENCES "usuario"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "contribucion_proyecto_id_plataforma_evento_externo_id_key" ON "contribucion"("proyecto_id", "plataforma", "evento_externo_id");
CREATE INDEX IF NOT EXISTS "contribucion_proyecto_id_estado_idx" ON "contribucion"("proyecto_id", "estado");
CREATE INDEX IF NOT EXISTS "contribucion_colaborador_id_estado_idx" ON "contribucion"("colaborador_id", "estado");
