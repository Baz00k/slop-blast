import { secureResponse } from "./http.mjs";

export function serverOptions(options) {
  return {
    ...options,
    // srvx interprets this value in seconds, not milliseconds.
    gracefulShutdown: { gracefulTimeout: 5 },
    error(error) {
      console.error("Request failed", error);
      return secureResponse(
        new Response("Internal server error\n", {
          status: 500,
          headers: {
            "Cache-Control": "no-store",
            "Content-Type": "text/plain; charset=utf-8",
          },
        }),
      );
    },
  };
}
