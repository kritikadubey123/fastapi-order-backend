const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const mongoose = require("mongoose");
const productsRouter = require("./routes/products");
const ordersRouter = require("./routes/orders");
const { getRedisStatus } = require("./config/redis");
const { requireAdminKey } = require("./middleware/adminAuth");

function createApp() {
  const app = express();

  const allowedOrigins = (process.env.CORS_ORIGIN || "*")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(helmet());
  app.use(
    cors({
      origin: allowedOrigins.includes("*") ? "*" : allowedOrigins,
      allowedHeaders: ["Content-Type", "Authorization", "X-Admin-Key"],
      exposedHeaders: ["X-Cache", "X-RateLimit-Limit", "X-RateLimit-Remaining"],
    })
  );
  app.use(express.json());

  app.get("/api/health", (req, res) => {
    const mongoStates = ["disconnected", "connected", "connecting", "disconnecting"];
    res.json({
      status: "ok",
      mongodb: mongoStates[mongoose.connection.readyState] || "unknown",
      redis: getRedisStatus(),
      adminProtected: Boolean(process.env.ADMIN_API_KEY),
    });
  });

  app.post("/api/admin/verify", requireAdminKey, (req, res) => {
    res.json({ ok: true });
  });

  app.use("/api/products", productsRouter);
  app.use("/api/orders", ordersRouter);

  // Central error handler
  app.use((err, req, res, next) => {
    if (err?.type === "entity.parse.failed") {
      return res.status(400).json({ detail: "Invalid JSON payload" });
    }
    console.error("[server error]", err);
    return res.status(500).json({ detail: "Internal server error" });
  });

  return app;
}

module.exports = { createApp };
