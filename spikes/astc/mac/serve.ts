/** @file Serves the spike page: `bun spikes/astc/mac/serve.ts` on port 4431 (bundles main.ts once at start). */
const built = await Bun.build({ entrypoints: [`${import.meta.dir}/main.ts`], target: "browser" });

if (!built.success) throw new AggregateError(built.logs);

const script = await built.outputs[0]!.text();

Bun.serve({
  port: Number(process.env.PORT ?? 4431),
  fetch(request) {
    if (new URL(request.url).pathname === "/main.js") return new Response(script, { headers: { "content-type": "text/javascript" } });

    return new Response('<!doctype html><meta charset="utf-8"><title>astc spike</title><body>running…<script type="module" src="/main.js"></script>', {
      headers: { "content-type": "text/html" }
    });
  }
});
console.log(`astc spike on http://localhost:${process.env.PORT ?? 4431}`);
