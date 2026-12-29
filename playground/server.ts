import playground from "./index.html"

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: Number(Bun.env.PLAYGROUND_PORT ?? 3030),
  development: false,
  routes: { "/": playground }
})
console.log(`effect-qb playground at ${server.url}`)
