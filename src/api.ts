import express from "express";
import { RunError, type RunService } from "./runs.js";

export function createApiRouter(service: RunService): express.Router {
  const router = express.Router();
  const handle = (status: number, run: (req: express.Request) => unknown): express.RequestHandler =>
    async (req, res) => {
      res.set("Cache-Control", "no-store");
      try {
        res.status(status).json(await run(req));
      } catch (error) {
        if (!(error instanceof RunError)) console.error("API request failed:", error);
        res.status(error instanceof RunError ? error.status : 500)
          .json({ error: error instanceof RunError ? error.message : "Request failed." });
      }
    };
  router.get("/workflows", handle(200, () => ({ workflows: service.catalog() })));
  router.post("/suggestions", handle(200, (req) => service.suggest(req.body?.request)));
  router.get("/runs", handle(200, (req) => service.list(req.query)));
  router.post("/runs", handle(202, (req) => service.start(req.body?.question, req.body?.workflow)));
  router.get("/runs/:id", handle(200, (req) => service.get(req.params.id)));
  router.get("/runs/:id/content", handle(200, (req) => service.content(req.params.id, req.query.part)));
  router.post("/runs/:id/decision", handle(200, (req) =>
    service.decide(req.params.id, req.body?.round, req.body?.action, req.body?.feedback)));
  return router;
}
