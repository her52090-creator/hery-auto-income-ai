
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/status") {
      return Response.json({
        app: "HERY AUTO INCOME AI V3",
        status: "online",
        hosting: "Cloudflare Workers"
      });
    }

    return new Response(
      "HERY AUTO INCOME AI V3 berhasil dijalankan!",
      {
        headers: {
          "Content-Type": "text/plain; charset=utf-8"
        }
      }
    );
  }
};
