import type { Plataforma } from "./webhooks.js";

export const URL_NO_ADMITIDA = "Solo se admiten enlaces de GitHub, Figma o Trello";

const HOSTS: Record<string, Plataforma> = {
  "github.com": "GitHub",
  "figma.com": "Figma",
  "trello.com": "Trello",
};

/** HU42: devuelve la plataforma y la URL normalizada, o null si no es un enlace admitido. */
export function leerEnlace(valor: string): { plataforma: Plataforma; url: string } | null {
  let u: URL;
  try {
    u = new URL(valor.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return null;
  const plataforma = HOSTS[u.hostname.replace(/^www\./, "")];
  if (!plataforma || u.pathname.replace(/\/+$/, "") === "") return null;
  const url = u.toString().replace(/\/$/, "");
  return url.length <= 500 ? { plataforma, url } : null;
}
