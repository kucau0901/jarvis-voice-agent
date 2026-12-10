import type { Env } from "../types.ts";
import { err, json, readBytes, readObjectOrEmpty } from "../lib/http.ts";
import { MAX_FIRMWARE } from "../lib/firmware.ts";
import { stateStub } from "../lib/state-client.ts";
import { fileHeaders } from "../lib/workshop.ts";

const NONE = "firmware needs the STATE Durable Object";

/**
 * Settings → Wall panel firmware (lib/firmware.ts), for the owner key and admins:
 *
 *   GET    /api/firmware        {firmware: [{id, version, size, at, latest}]}: the kept ones, newest first
 *   POST   /api/firmware        one uploaded, the body the file itself: the latest at once
 *   PATCH  /api/firmware        {id}: a kept one made the latest
 *   DELETE /api/firmware?id=    one removed
 */
export async function handleFirmware(req: Request, env: Env): Promise<Response> {
  const state = stateStub(env);
  if (!state) return err(503, NONE);
  const gone = () => err(404, "that firmware is not kept any more");
  if (req.method === "GET") return json({ firmware: await state.firmwareList() });
  if (req.method === "POST") {
    const bytes = await readBytes(req, MAX_FIRMWARE);
    if (!bytes) return err(413, "that file is too big: the wall panel has room for 6 MB of firmware");
    // Checked in the object, which may take longer over it than a Worker on the free plan.
    const f = await state.firmwareAdd(bytes, Date.now());
    return typeof f === "string" ? err(400, f) : json({ firmware: f }, { status: 201 });
  }
  if (req.method === "PATCH") {
    const { id } = await readObjectOrEmpty(req);
    const f = typeof id === "string" ? await state.firmwareUse(id) : null;
    return f ? json({ firmware: f }) : gone();
  }
  if (req.method === "DELETE") return (await state.firmwareRemove(new URL(req.url).searchParams.get("id") ?? "")) ? json({ ok: true }) : gone();
  return err(405, "method not allowed");
}

/**
 * What a wall panel reads (docs/api.md, "Wall panel firmware"), with any credential:
 *
 *   GET /api/v1/firmware                     {firmware: {id, version, size}}, the latest, or null
 *   GET /api/v1/firmware/image?id=&from=     its bytes from there on, a piece at a time
 */
export async function handlePanelFirmware(req: Request, env: Env, url: URL): Promise<Response> {
  if (req.method !== "GET") return err(405, "GET only");
  const state = stateStub(env);
  if (!state) return err(503, NONE);
  if (url.pathname === "/api/v1/firmware") {
    const f = (await state.firmwareList()).find((x) => x.latest);
    return json({ firmware: f ? { id: f.id, version: f.version, size: f.size } : null }, { headers: { "cache-control": "no-store" } });
  }
  const from = url.searchParams.get("from") ?? "";
  const bytes = /^\d+$/.test(from) ? await state.firmwareBytes(url.searchParams.get("id") ?? "", Number(from)) : null;
  if (!bytes) return err(404, "no firmware is kept under that id, or it ends before that byte");
  return new Response(bytes as Uint8Array<ArrayBuffer>, { headers: fileHeaders("jarvis_panel.bin", bytes.length) });
}
