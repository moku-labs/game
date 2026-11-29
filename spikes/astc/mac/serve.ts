/** @file Serves the spike pages on PORT (default 4431): `/` block check (main.ts), `/h` the astc.js harness; `/data/*` from DATA. */
const pages: Record<string, string> = {};

for (const name of ["main", "harness"]) {
  const built = await Bun.build({ entrypoints: [`${import.meta.dir}/${name}.ts`], target: "browser" });

  if (!built.success) throw new AggregateError(built.logs);
  pages[name] = await built.outputs[0]!.text();
}

const page = (script: string): Response =>
  new Response(`<!doctype html><meta charset="utf-8"><title>astc spike</title><body>running…<script type="module" src="/${script}.js"></script>`, {
    headers: { "content-type": "text/html" }
  });

Bun.serve({
  port: Number(process.env.PORT ?? 4431),
  fetch(request) {
    const at = new URL(request.url).pathname;

    if (at === "/main.js" || at === "/harness.js") return new Response(pages[at.slice(1, -3)], { headers: { "content-type": "text/javascript" } });
    if (at === "/astc.js") return new Response(Bun.file(`${import.meta.dir}/../astc.js`));
    if (at.startsWith("/data/") && process.env.DATA) return new Response(Bun.file(`${process.env.DATA}/${at.slice(6)}`));

    return page(at === "/h" ? "harness" : "main");
  }
});
console.log(`astc spike on http://localhost:${process.env.PORT ?? 4431}`);
