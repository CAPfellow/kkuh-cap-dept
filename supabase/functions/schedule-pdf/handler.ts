import {
  type EnvGet,
  secretKeys,
  timingSafeEqual,
} from "../reminder-mail/handler.ts";
import { render } from "./render.ts";
import { Buffer } from "node:buffer";

export async function handle(req: Request, env: EnvGet): Promise<Response> {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const key = req.headers.get("apikey");
  if (!key || !secretKeys(env).some((k) => timingSafeEqual(k, key))) {
    return new Response(null, { status: 401 });
  }
  try {
    const bytes = await render(await req.json());
    return Response.json({ content: Buffer.from(bytes).toString("base64") });
  } catch {
    console.error("Clinic PDF rendering failed");
    return new Response(null, { status: 500 });
  }
}
