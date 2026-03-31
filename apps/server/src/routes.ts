import fs from "node:fs";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply } from "fastify";
import { ProjectEventBus } from "./event-bus.js";
import { ProjectService } from "./project-service.js";

const sendError = (reply: FastifyReply, error: unknown): FastifyReply => {
  const message = error instanceof Error ? error.message : String(error);
  return reply.status(400).send({ error: message });
};

export const registerRoutes = async (
  app: FastifyInstance,
  service: ProjectService,
  eventBus: ProjectEventBus,
  publicDir: string,
): Promise<void> => {
  app.post("/api/requirements/decompose", async (request, reply) => {
    try {
      return reply.send(await service.decomposeRequirement(request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/projects", async (request, reply) => {
    try {
      return reply.status(201).send(service.createProject(request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get("/api/projects/:id", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(service.getProjectDetail(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/projects/:id/repo-init", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(await service.initializeRepository(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.patch("/api/task-nodes/:id", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(service.updateTaskNode(id, request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/decompose", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(await service.decomposeTaskNode(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/plan", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.status(202).send(service.planTaskNode(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/approve-plan", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(service.approvePlan(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/execute", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.status(202).send(service.executeTaskNode(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/chat", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.status(202).send(service.chatTaskNode(id, request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get("/api/task-nodes/:id/session", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const { provider } = request.query as { provider?: "codex" | "claude" };
      return reply.send(await service.getTaskNodeSession(id, provider));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/session/mode", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(await service.setTaskNodeSessionMode(id, request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/task-nodes/:id/session/model", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(await service.setTaskNodeSessionModel(id, request.body));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.post("/api/runs/:id/cancel", async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return reply.send(await service.cancelRun(id));
    } catch (error) {
      return sendError(reply, error);
    }
  });

  app.get("/api/projects/:id/events", async (request, reply) => {
    const { id } = request.params as { id: string };
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    const writeEvent = (payload: unknown): void => {
      reply.raw.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    writeEvent({ type: "connected", projectId: id });

    const unsubscribe = eventBus.subscribe(id, (event) => {
      writeEvent(event);
    });

    request.raw.on("close", () => {
      unsubscribe();
      reply.raw.end();
    });
  });

  if (fs.existsSync(publicDir)) {
    await app.register(fastifyStatic, {
      root: publicDir,
      prefix: "/",
      wildcard: false,
    });

    app.get("/*", async (_request, reply) => reply.sendFile("index.html"));
  }
};
