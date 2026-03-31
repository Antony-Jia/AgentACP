import fs from "node:fs";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { loadConfig } from "./config.js";
import { AppDatabase } from "./db.js";
import { ProjectEventBus } from "./event-bus.js";
import { GitService } from "./git-service.js";
import { RunOrchestrator } from "./orchestrator.js";
import { PlannerService } from "./planner.js";
import { ProjectService } from "./project-service.js";
import { registerRoutes } from "./routes.js";

export const buildApp = async () => {
  const config = loadConfig();
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(config.workspaceRoot, { recursive: true });

  const database = new AppDatabase(config.databasePath);
  const eventBus = new ProjectEventBus();
  const planner = new PlannerService({
    apiKey: config.plannerApiKey,
    model: config.openAiModel,
  });
  const gitService = new GitService(config.workspaceRoot);
  const orchestrator = new RunOrchestrator(database, eventBus, config.providerConfigs, config.providerStatuses);
  const projectService = new ProjectService(database, planner, gitService, orchestrator, eventBus);

  const app = Fastify({ logger: true });
  await app.register(cors, { origin: true });
  await registerRoutes(app, projectService, eventBus, config.publicDir);
  app.addHook("onClose", async () => {
    await orchestrator.close();
    database.close();
  });

  return { app, config };
};
