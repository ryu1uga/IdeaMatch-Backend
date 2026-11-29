import { createHmac, timingSafeEqual } from "node:crypto";

// ---------------------------------------------------------------------------
// HU43: autenticidad y lectura de los eventos externos. Funciones puras.
//
//  Cada herramienta vinculada tiene un secreto. Se acepta el evento si llega:
//   - GitHub: cabecera X-Hub-Signature-256 (HMAC-SHA256 del cuerpo)
//   - Figma:  campo "passcode" en el cuerpo
//   - Trello: parámetro ?secret= en la URL registrada (no permite cabeceras)
//   - Cualquier automatización: cabecera X-Webhook-Secret
// ---------------------------------------------------------------------------

export type Plataforma = "GitHub" | "Figma" | "Trello";

export interface EventoExterno {
  /** Identificador en la herramienta, para no registrar dos veces un reenvío */
  externalId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  summary: string;
  url: string | null;
}

export const MAX_EVENTOS_POR_ENVIO = 20;

const iguales = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export interface Credenciales {
  signature?: string;
  headerSecret?: string;
  querySecret?: string;
}

export function esAutentico(plataforma: Plataforma, secreto: string, rawBody: Buffer, body: unknown, c: Credenciales) {
  if (c.headerSecret && iguales(c.headerSecret, secreto)) return true;
  if (plataforma === "GitHub") {
    const esperado = `sha256=${createHmac("sha256", secreto).update(rawBody).digest("hex")}`;
    return !!c.signature && iguales(c.signature, esperado);
  }
  if (plataforma === "Figma") {
    const passcode = obj(body).passcode;
    return typeof passcode === "string" && iguales(passcode, secreto);
  }
  return !!c.querySecret && iguales(c.querySecret, secreto);
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const texto = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null);
const correo = (v: unknown) => {
  const t = texto(v, 255)?.toLowerCase();
  return t && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t) ? t : null;
};
const enlace = (v: unknown) => {
  const t = texto(v, 500);
  return t && /^https?:\/\//i.test(t) ? t : null;
};

/** Formato común: { actorEmail, summary, url?, externalId?, actorName? } */
function generico(b: Obj): EventoExterno[] {
  const summary = texto(b.summary, 300);
  if (!summary) return [];
  return [
    {
      externalId: texto(b.externalId, 200),
      actorEmail: correo(b.actorEmail),
      actorName: texto(b.actorName, 120),
      summary,
      url: enlace(b.url),
    },
  ];
}

function github(b: Obj): EventoExterno[] {
  if (Array.isArray(b.commits)) {
    return b.commits.slice(0, MAX_EVENTOS_POR_ENVIO).flatMap((raw): EventoExterno[] => {
      const c = obj(raw);
      const autor = obj(c.author);
      const id = texto(c.id, 100);
      const mensaje = texto(c.message, 1000)?.split("\n")[0];
      if (!id || !mensaje) return [];
      return [
        {
          externalId: `commit:${id}`,
          actorEmail: correo(autor.email),
          actorName: texto(autor.name, 120),
          summary: `Commit ${id.slice(0, 7)}: ${mensaje}`.slice(0, 300),
          url: enlace(c.url),
        },
      ];
    });
  }
  const pr = obj(b.pull_request);
  // Solo cuentan los pull requests fusionados. GitHub no envía el correo del autor.
  if (b.action === "closed" && pr.merged === true) {
    const autor = obj(pr.user);
    return [
      {
        externalId: `pr:${String(pr.number)}`,
        actorEmail: correo(autor.email),
        actorName: texto(autor.login, 120),
        summary: `Pull request #${String(pr.number)}: ${texto(pr.title, 250) ?? "sin título"}`.slice(0, 300),
        url: enlace(pr.html_url),
      },
    ];
  }
  return [];
}

function figma(b: Obj): EventoExterno[] {
  const quien = obj(b.triggered_by);
  const tipo = texto(b.event_type, 60);
  if (!tipo || tipo === "PING") return [];
  const archivo = texto(b.file_name, 200) ?? "archivo de Figma";
  const key = texto(b.file_key, 100);
  const fecha = texto(b.timestamp, 40);
  return [
    {
      externalId: key && fecha ? `${tipo}:${key}:${fecha}` : null,
      actorEmail: correo(quien.email),
      actorName: texto(quien.handle, 120),
      summary: `Cambios en «${archivo}»`.slice(0, 300),
      url: key ? `https://www.figma.com/file/${encodeURIComponent(key)}` : null,
    },
  ];
}

function trello(b: Obj): EventoExterno[] {
  const a = obj(b.action);
  const id = texto(a.id, 100);
  if (!id) return [];
  const quien = obj(a.memberCreator);
  const datos = obj(a.data);
  const tarjeta = obj(datos.card);
  const nombre = texto(tarjeta.name, 200);
  if (!nombre) return [];
  const lista = texto(obj(datos.listAfter).name, 60);
  const corto = texto(tarjeta.shortLink, 40);
  return [
    {
      externalId: `action:${id}`,
      actorEmail: correo(quien.email),
      actorName: texto(quien.fullName, 120) ?? texto(quien.username, 120),
      summary: (lista ? `Tarjeta «${nombre}» movida a «${lista}»` : `Actividad en la tarjeta «${nombre}»`).slice(0, 300),
      url: corto ? `https://trello.com/c/${encodeURIComponent(corto)}` : null,
    },
  ];
}

export function leerEventos(plataforma: Plataforma, body: unknown): EventoExterno[] {
  const b = obj(body);
  if (typeof b.summary === "string") return generico(b);
  if (plataforma === "GitHub") return github(b);
  return plataforma === "Figma" ? figma(b) : trello(b);
}
