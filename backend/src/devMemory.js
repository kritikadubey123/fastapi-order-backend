require("dotenv").config();
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { createApp } = require("./app");
const { initRedis, closeRedis } = require("./config/redis");
const Product = require("./models/Product");

const PORT = Number(process.env.PORT || 5000);

async function start() {
  const mongoServer = await MongoMemoryServer.create();
  const uri = mongoServer.getUri();
  await mongoose.connect(uri);
  console.log(`[mongodb-memory-server] running at ${uri}`);

  // Seed initial sample products for immediate local testing
  const count = await Product.countDocuments();
  if (count === 0) {
    await Product.insertMany([
      {
        name: "Wireless Mechanical Keyboard",
        description: "Hot-swappable tactile switches, USB-C + Bluetooth",
        price: 89.99,
        stock: 12,
      },
      {
        name: "Ergonomic Wireless Mouse",
        description: "Silent clicks, 4000 DPI optical sensor",
        price: 34.5,
        stock: 20,
      },
      {
        name: "27\" 144Hz Gaming Monitor",
        description: "1080p IPS panel, 1ms response time",
        price: 219.0,
        stock: 4,
      },
      {
        name: "USB-C Multiport Hub",
        description: "HDMI 4K, 100W PD, 3x USB 3.0",
        price: 29.99,
        stock: 0,
      },
    ]);
    console.log("[seed] inserted 4 sample products");
  }

  initRedis(process.env.REDIS_URL);

  const app = createApp();
  const server = app.listen(PORT, () => {
    console.log(`[server] listening on http://localhost:${PORT}`);
  });

  const shutdown = async () => {
    server.close(async () => {
      await closeRedis();
      await mongoose.disconnect();
      await mongoServer.stop();
      process.exit(0);
    });
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

start().catch((err) => {
  console.error("[dev:memory error]", err);
  process.exit(1);
});
