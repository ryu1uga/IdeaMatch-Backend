import { Router, type Request } from "express";
import { z } from "zod";
import { defineRoute } from "../../lib/route.js";
import { registerTag } from "../../lib/openapi.js";
import { idParam } from "../../lib/schemas.js";
import { env } from "../../config/env.js";
import { contribucionesService as svc, ESTADOS_CONTRIBUCION } from "./contribuciones.service.js";
import type { Plataforma } from "./webhooks.js";

const router = Router();
const base = "/api";
const tag = "Contribuciones";
registerTag(
  tag,
  "HU41–HU43 — Herramientas vinculadas, eventos externos (webhooks) y contribuciones.\n\n" +
    "Estados: `pendiente` → `validada` | `rechazada`. Si el correo del evento no coincide con ninguna cuenta: `no_asociada`.",
);

/** URL pública de la API, para mostrar al creador la dirección de su webhook */
const publicUrl = (req: Request) => (env.PUBLIC_URL ?? `${req.protocol}://${req.get("host")}`).replace(/\/+$/, "");

const projectParams = z.object({ id: idParam });

defineRoute(
  router,
  base,
  {
    method: "get",
    path: "/projects/:id/tools",
    tag,
    summary: "Herramientas vinculadas",
    description:
      "`200 { tools: [{ id, tool, url, linkedAt, webhook? }], canManage }`. `webhook { url, secret }` solo lo recibe el creador. " +
      "`403 NOT_MEMBER`.",
    params: projectParams,
  },
  ({ params, userId, req }) => svc.listTools(params.id, userId, publicUrl(req)),
);

defineRoute(
  router,
  base,
  {
    method: "post",
    path: "/projects/:id/tools",
    tag,
    summary: "Vincular herramienta",
    description: "Solo el creador. `201 { tool }` · `400 INVALID_TOOL_URL` · `403 NOT_OWNER` · `409 TOOL_ALREADY_LINKED`.",
    params: projectParams,
    body: z.object({
      url: z.string().trim().min(1, "Obligatorio").max(500).meta({ example: "https://github.com/equipo/repo" }),
    }),
  },
  ({ params, userId, body, req }) => svc.linkTool(params.id, userId, body.url, publicUrl(req)),
);

defineRoute(
  router,
  base,
  {
    method: "delete",
    path: "/projects/:id/tools/:toolId",
    tag,
    summary: "Desvincular herramienta",
    description: "Solo el creador. `204` · `403 NOT_OWNER` · `404 TOOL_NOT_FOUND`.",
    params: z.object({ id: idParam, toolId: idParam }),
  },
  ({ params, userId }) => svc.unlinkTool(params.id, params.toolId, userId),
);

const webhookParams = z.object({ platform: z.enum(["github", "figma", "trello"]), toolId: idParam });
const PLATAFORMAS: Record<"github" | "figma" | "trello", Plataforma> = { github: "GitHub", figma: "Figma", trello: "Trello" };

// Trello comprueba la dirección con HEAD antes de registrar el webhook
router.head("/webhooks/:platform/:toolId", (_req, res) => void res.status(200).end());

defineRoute(
  router,
  base,
  {
    method: "post",
    path: "/webhooks/:platform/:toolId",
    tag,
    summary: "Recibir evento externo (webhook)",
    description:
      "Sin token de usuario: se autentica con el secreto de la herramienta (GitHub: `X-Hub-Signature-256`; Figma: " +
      "`passcode`; Trello: `?secret=`; automatizaciones: `X-Webhook-Secret`).\n\n" +
      "Acepta el formato nativo o `{ actorEmail, summary, url?, externalId?, actorName? }`.\n\n" +
      "`200 { received, created }` · `403 INVALID_SIGNATURE` · `404 WEBHOOK_NOT_FOUND`.",
    auth: false,
    status: 200,
    params: webhookParams,
  },
  ({ params, req }) =>
    svc.receive(PLATAFORMAS[params.platform], params.toolId, req.rawBody ?? Buffer.alloc(0), req.body, {
      signature: req.get("x-hub-signature-256"),
      headerSecret: req.get("x-webhook-secret"),
      querySecret: typeof req.query.secret === "string" ? req.query.secret : undefined,
    }),
);

defineRoute(
  router,
  base,
  {
    method: "get",
    path: "/me/contributions",
    tag,
    summary: "Contribuciones de mis proyectos",
    description: "Para el creador. `200 [contribution]`, de la más reciente a la más antigua.",
    query: z.object({ status: z.enum(ESTADOS_CONTRIBUCION).optional() }),
  },
  ({ userId, query }) => svc.listForCreator(userId, query.status),
);

for (const [accion, estado] of [["validate", "Validada"], ["reject", "Rechazada"]] as const) {
  defineRoute(
    router,
    base,
    {
      method: "post",
      path: `/contributions/:id/${accion}`,
      tag,
      summary: accion === "validate" ? "Validar contribución" : "Rechazar contribución",
      description:
        "Solo el creador. `200 { contribution }` · `403 NOT_OWNER` · `404 CONTRIBUTION_NOT_FOUND` · " +
        "`409 NOT_ASSOCIATED` · `409 NOT_PENDING`.",
      status: 200,
      params: z.object({ id: idParam }),
    },
    ({ params, userId }) => svc.review(params.id, userId, estado),
  );
}

defineRoute(
  router,
  base,
  {
    method: "get",
    path: "/users/:id/contributions",
    tag,
    summary: "Contribuciones validadas de un usuario",
    description: "HU41. `200 [contribution]`: solo las validadas por el creador, sin correos.",
    params: z.object({ id: idParam }),
  },
  ({ params }) => svc.listValidatedForUser(params.id),
);

export const contribucionesModule = { base: "/", router };
