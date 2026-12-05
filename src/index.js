
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/status") {
      return Response.json({
        app: "HERY AUTO INCOME AI V3",
        status: "online"
      });
    }

    return env.ASSETS.fetch(request);
  }
};
