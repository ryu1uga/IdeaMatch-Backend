import { randomBytes } from "node:crypto";
import { Prisma } from "../../generated/prisma/client.js";
import { prisma } from "../../lib/prisma.js";
import { HttpError } from "../../utils/http-error.js";
import { esParticipante } from "../equipo/acceso.js";
import { leerEnlace, URL_NO_ADMITIDA } from "./herramientas.js";
import { esAutentico, leerEventos, type Credenciales, type Plataforma } from "./webhooks.js";

const ESTADO_API = {
  Pendiente: "pendiente",
  Validada: "validada",
  Rechazada: "rechazada",
  No_Asociada: "no_asociada",
} as const;
export const ESTADOS_CONTRIBUCION = ["pendiente", "validada", "rechazada", "no_asociada"] as const;
export type EstadoApi = (typeof ESTADOS_CONTRIBUCION)[number];
const estadoDb = (s: EstadoApi) => Object.entries(ESTADO_API).find(([, v]) => v === s)![0];

/** Cuentas con las que no se asocia un evento: correo sin confirmar o cuenta bloqueada */
const NO_ASOCIABLES = ["Pendiente_Verificacion", "Suspendido", "Baja"];

const select = {
  id: true,
  plataforma: true,
  resumen: true,
  url: true,
  actorEmail: true,
  actorNombre: true,
  estado: true,
  fechaRecepcion: true,
  fechaRevision: true,
  proyecto: { select: { id: true, titulo: true, creadorId: true } },
  colaborador: { select: { id: true, nombres: true, apellidos: true } },
} as const satisfies Prisma.ContribucionSelect;

type Row = Prisma.ContribucionGetPayload<{ select: typeof select }>;

/** `incluirCorreo`: el correo del evento solo lo ve el creador del proyecto */
function toDto(c: Row, incluirCorreo: boolean) {
  return {
    id: c.id,
    project: { id: c.proyecto.id, name: c.proyecto.titulo },
    creatorId: c.proyecto.creadorId,
    tool: c.plataforma.toLowerCase(),
    summary: c.resumen,
    url: c.url,
    actorEmail: incluirCorreo ? c.actorEmail : null,
    actorName: c.actorNombre,
    collaborator: c.colaborador
      ? { id: c.colaborador.id, name: `${c.colaborador.nombres} ${c.colaborador.apellidos}`.trim() }
      : null,
    status: ESTADO_API[c.estado as keyof typeof ESTADO_API],
    receivedAt: c.fechaRecepcion,
    reviewedAt: c.fechaRevision,
  };
}

async function proyecto(projectId: bigint) {
  const p = await prisma.proyecto.findUnique({ where: { id: projectId }, select: { creadorId: true } });
  if (!p) throw HttpError.notFound("El proyecto no existe o fue eliminado", "PROJECT_NOT_FOUND");
  return p;
}

async function proyectoPropio(projectId: bigint, userId: bigint) {
  const p = await proyecto(projectId);
  if (p.creadorId !== userId) {
    throw HttpError.forbidden("Solo el creador del proyecto puede gestionar sus herramientas", "NOT_OWNER");
  }
}

const nuevoSecreto = () => randomBytes(24).toString("hex");

const herramientaSelect = { id: true, plataforma: true, url: true, secreto: true, fechaVinculacion: true } as const;
type Herramienta = Prisma.EntregaProyectoGetPayload<{ select: typeof herramientaSelect }>;

/** `baseUrl` solo se pasa al creador: incluye la URL y el secreto del webhook */
function toToolDto(h: Herramienta, baseUrl?: string) {
  const tool = h.plataforma.toLowerCase();
  return {
    id: h.id,
    tool,
    url: h.url,
    linkedAt: h.fechaVinculacion,
    ...(baseUrl && h.secreto
      ? {
          webhook: {
            url: `${baseUrl}/api/webhooks/${tool}/${h.id}${tool === "trello" ? `?secret=${h.secreto}` : ""}`,
            secret: h.secreto,
          },
        }
      : {}),
  };
}

const ADMITIDAS = ["GitHub", "Figma", "Trello"];

export const contribucionesService = {
  // ---------- HU42: herramientas vinculadas ----------
  async listTools(projectId: bigint, userId: bigint, baseUrl: string) {
    const p = await proyecto(projectId);
    const esCreador = p.creadorId === userId;
    if (!esCreador && !(await esParticipante(projectId, userId))) {
      throw HttpError.forbidden("Solo el equipo del proyecto puede ver sus herramientas", "NOT_MEMBER");
    }
    const rows = await prisma.entregaProyecto.findMany({
      where: { proyectoId: projectId, plataforma: { in: ADMITIDAS } },
      orderBy: { fechaVinculacion: "asc" },
      select: herramientaSelect,
    });
    if (esCreador) {
      // los enlaces creados antes de los webhooks reciben su secreto la primera vez
      for (const h of rows.filter((x) => !x.secreto)) {
        await prisma.entregaProyecto.updateMany({ where: { id: h.id, secreto: null }, data: { secreto: nuevoSecreto() } });
        h.secreto = (await prisma.entregaProyecto.findUniqueOrThrow({ where: { id: h.id }, select: { secreto: true } })).secreto;
      }
    }
    return { tools: rows.map((h) => toToolDto(h, esCreador ? baseUrl : undefined)), canManage: esCreador };
  },

  async linkTool(projectId: bigint, userId: bigint, url: string, baseUrl: string) {
    await proyectoPropio(projectId, userId);
    const enlace = leerEnlace(url);
    if (!enlace) throw HttpError.badRequest(URL_NO_ADMITIDA, "INVALID_TOOL_URL");
    try {
      const h = await prisma.entregaProyecto.create({
        data: { proyectoId: projectId, colaboradorId: userId, ...enlace, secreto: nuevoSecreto() },
        select: herramientaSelect,
      });
      return { tool: toToolDto(h, baseUrl) };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
        throw HttpError.conflict("Ese enlace ya está vinculado a un proyecto", "TOOL_ALREADY_LINKED");
      }
      throw err;
    }
  },

  async unlinkTool(projectId: bigint, toolId: bigint, userId: bigint) {
    await proyectoPropio(projectId, userId);
    const r = await prisma.entregaProyecto.deleteMany({ where: { id: toolId, proyectoId: projectId } });
    if (!r.count) throw HttpError.notFound("El enlace no existe", "TOOL_NOT_FOUND");
  },

  // ---------- HU43: recepción y revisión ----------
  async receive(plataforma: Plataforma, toolId: bigint, rawBody: Buffer, body: unknown, credenciales: Credenciales) {
    const h = await prisma.entregaProyecto.findUnique({
      where: { id: toolId },
      select: { id: true, proyectoId: true, plataforma: true, secreto: true },
    });
    if (!h || h.plataforma !== plataforma) throw HttpError.notFound("El webhook no existe", "WEBHOOK_NOT_FOUND");
    if (!h.secreto || !esAutentico(plataforma, h.secreto, rawBody, body, credenciales)) {
      throw HttpError.forbidden("Firma o secreto de webhook inválido", "INVALID_SIGNATURE");
    }

    const eventos = leerEventos(plataforma, body);
    const correos = [...new Set(eventos.flatMap((e) => (e.actorEmail ? [e.actorEmail] : [])))];
    const cuentas = correos.length
      ? await prisma.usuario.findMany({
          where: {
            estado: { notIn: NO_ASOCIABLES },
            OR: correos.map((email) => ({ email: { equals: email, mode: "insensitive" as const } })),
          },
          select: { id: true, email: true },
        })
      : [];
    const porCorreo = new Map(cuentas.map((u) => [u.email.toLowerCase(), u.id]));

    const data = eventos.map((e) => {
      const colaboradorId = (e.actorEmail && porCorreo.get(e.actorEmail)) || null;
      return {
        proyectoId: h.proyectoId,
        entregaId: h.id,
        colaboradorId,
        plataforma,
        resumen: e.summary,
        url: e.url,
        actorEmail: e.actorEmail,
        actorNombre: e.actorName,
        estado: colaboradorId ? "Pendiente" : "No_Asociada",
        eventoExternoId: e.externalId,
      };
    });
    const { count } = data.length ? await prisma.contribucion.createMany({ data, skipDuplicates: true }) : { count: 0 };
    return { received: eventos.length, created: count };
  },

  async listForCreator(userId: bigint, status?: EstadoApi) {
    const rows = await prisma.contribucion.findMany({
      where: { proyecto: { creadorId: userId }, ...(status && { estado: estadoDb(status) }) },
      orderBy: [{ fechaRecepcion: "desc" }, { id: "desc" }],
      take: 200,
      select,
    });
    return rows.map((c) => toDto(c, true));
  },

  async review(id: bigint, userId: bigint, next: "Validada" | "Rechazada") {
    const c = await prisma.contribucion.findUnique({ where: { id }, select });
    if (!c) throw HttpError.notFound("La contribución no existe", "CONTRIBUTION_NOT_FOUND");
    if (c.proyecto.creadorId !== userId) {
      throw HttpError.forbidden("Solo el creador del proyecto puede revisar esta contribución", "NOT_OWNER");
    }
    if (c.estado === "No_Asociada") {
      throw HttpError.conflict("Una contribución no asociada no se puede validar", "NOT_ASSOCIATED");
    }
    const r = await prisma.contribucion.updateMany({
      where: { id, estado: "Pendiente" },
      data: { estado: next, fechaRevision: new Date() },
    });
    if (!r.count) throw HttpError.conflict("Esta contribución ya no está pendiente de validación", "NOT_PENDING");
    return { contribution: toDto(await prisma.contribucion.findUniqueOrThrow({ where: { id }, select }), true) };
  },

  /** HU41: solo las validadas por el creador; nunca incluye correos */
  async listValidatedForUser(userId: bigint) {
    const rows = await prisma.contribucion.findMany({
      where: { colaboradorId: userId, estado: "Validada", proyecto: { estado: { notIn: ["Borrador", "Suspendido"] } } },
      orderBy: [{ fechaRecepcion: "desc" }, { id: "desc" }],
      take: 50,
      select,
    });
    return rows.map((c) => toDto(c, false));
  },
};
