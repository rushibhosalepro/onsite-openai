import express from "express";
import { config } from "./config";
import { errorHandler } from "./lib/http";
import { interviewsRouter } from "./routes/interviews";

export function createApp() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use((_req, res, next) => {
    res.header("Access-Control-Allow-Origin", "*");
    res.header("Access-Control-Allow-Headers", "Content-Type");
    res.header("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS");
    next();
  });
  app.options("*splat", (_req, res) => res.sendStatus(204));
  app.get("/health", (_req, res) =>
    res.json({
      ok: true,
      runtime: "express",
      model: config.model,
      openAiConfigured: Boolean(config.openaiApiKey),
    }),
  );
  app.use("/api/interviews", interviewsRouter);
  app.use(errorHandler);
  return app;
}
