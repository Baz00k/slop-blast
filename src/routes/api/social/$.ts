import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/social/$")({
  server: {
    handlers: {
      ANY: async ({ request }) => {
        // Only the server handler imports Node/SQLite/WebAuthn modules. Start
        // removes this branch from the client route; .server.ts adds a guard.
        const { handleSocialRequest } =
          await import("../../../server/social.server");
        return handleSocialRequest(request);
      },
    },
  },
});
