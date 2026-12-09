require("dotenv").config();
const mongoose = require("mongoose");
const { createApp } = require("./app");
const { initRedis, closeRedis } = require("./config/redis");

const PORT = Number(process.env.PORT || 5000);
const MONGODB_URI =
  process.env.MONGODB_URI || "mongodb://localhost:27017/store_inventory";

async function start() {
  await mongoose.connect(MONGODB_URI);
  console.log("[mongodb] connected");

  initRedis(process.env.REDIS_URL);

  const app = createApp();
  const server = app.listen(PORT, () => {
    console.log(`[server] listening on port ${PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeRedis();
      await mongoose.disconnect();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((err) => {
  console.error("[startup error]", err);
  process.exit(1);
});
