/** Shot sink of the atlas bench: POST /<name>.png with a PNG data URL as the body writes <dir>/<name>.png. */
const dir = process.argv[2] ?? ".";
const port = Number(process.argv[3] ?? 8378);
const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-private-network": "true" };

Bun.serve({
  port,
  async fetch(request) {
    if (request.method !== "POST") return new Response("", { headers: cors });

    const name = new URL(request.url).pathname.replaceAll(/[^\w.-]/g, "");
    const body = await request.text();

    await Bun.write(`${dir}/${name}`, Buffer.from(body.slice(body.indexOf(",") + 1), "base64"));

    return new Response("ok", { headers: cors });
  }
});
