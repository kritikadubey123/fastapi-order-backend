const request = require("supertest");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const { createApp } = require("../src/app");
const Product = require("../src/models/Product");
const Order = require("../src/models/Order");
const { setRedisClient } = require("../src/config/redis");

let mongoServer;
let app;

/**
 * Lightweight in-memory Redis stub for deterministic cache & rate-limit testing.
 */
function createFakeRedis() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async set(key, value) {
      store.set(key, value);
      return "OK";
    },
    async keys(pattern) {
      const prefix = pattern.replace(/\*$/, "");
      return Array.from(store.keys()).filter((k) => k.startsWith(prefix));
    },
    async del(...keys) {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted += 1;
      }
      return deleted;
    },
    async incr(key) {
      const next = Number(store.get(key) || 0) + 1;
      store.set(key, String(next));
      return next;
    },
    async expire() {
      return 1;
    },
    clear() {
      store.clear();
    },
  };
}

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  app = createApp();
}, 120000);

afterAll(async () => {
  setRedisClient(null);
  await mongoose.disconnect();
  if (mongoServer) {
    await mongoServer.stop();
  }
});

beforeEach(async () => {
  await Product.deleteMany({});
  await Order.deleteMany({});
  setRedisClient(null);
  process.env.RATE_LIMIT_MAX = "30";
  delete process.env.ADMIN_API_KEY;
});

describe("Health & Products API", () => {
  test("GET /api/health returns ok and mongodb connected", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.mongodb).toBe("connected");
  });

  test("POST /api/products creates a product", async () => {
    const res = await request(app).post("/api/products").send({
      name: "Wireless Mouse",
      description: "Ergonomic mouse",
      price: 25.5,
      stock: 10,
    });

    expect(res.status).toBe(201);
    expect(res.body.name).toBe("Wireless Mouse");
    expect(res.body.stock).toBe(10);
    expect(res.body._id).toBeDefined();
  });

  test("POST /api/products rejects invalid payload", async () => {
    const res = await request(app).post("/api/products").send({
      name: "",
      price: -5,
      stock: 1,
    });
    expect(res.status).toBe(400);
  });

  test("GET /api/products supports pagination and search", async () => {
    await request(app).post("/api/products").send({
      name: "Mechanical Keyboard",
      description: "RGB switches",
      price: 75,
      stock: 5,
    });
    await request(app).post("/api/products").send({
      name: "USB-C Hub",
      description: "Multiport",
      price: 30,
      stock: 8,
    });

    const allRes = await request(app).get("/api/products?skip=0&limit=10");
    expect(allRes.status).toBe(200);
    expect(allRes.body).toHaveLength(2);

    const searchRes = await request(app).get("/api/products?search=Keyboard");
    expect(searchRes.status).toBe(200);
    expect(searchRes.body).toHaveLength(1);
    expect(searchRes.body[0].name).toBe("Mechanical Keyboard");
  });

  test("PATCH /api/products/:id/stock updates stock cleanly", async () => {
    const prod = await request(app).post("/api/products").send({
      name: "Desk Lamp",
      price: 20,
      stock: 5,
    });
    const id = prod.body._id;

    const restockRes = await request(app)
      .patch(`/api/products/${id}/stock`)
      .send({ delta: 7 });
    expect(restockRes.status).toBe(200);
    expect(restockRes.body.stock).toBe(12);

    const setRes = await request(app)
      .patch(`/api/products/${id}/stock`)
      .send({ stock: 3 });
    expect(setRes.status).toBe(200);
    expect(setRes.body.stock).toBe(3);

    const negRes = await request(app)
      .patch(`/api/products/${id}/stock`)
      .send({ delta: -10 });
    expect(negRes.status).toBe(400);
  });
});

describe("Orders API & Atomic Stock Deduction", () => {
  test("POST /api/orders succeeds and deducts stock", async () => {
    const prod = await request(app).post("/api/products").send({
      name: "Gaming Monitor",
      description: "144Hz 1080p",
      price: 200,
      stock: 4,
    });
    const productId = prod.body._id;

    const orderRes = await request(app)
      .post("/api/orders")
      .send({ productId, quantity: 2 });

    expect(orderRes.status).toBe(201);
    expect(orderRes.body.totalPrice).toBe(400);
    expect(orderRes.body.status).toBe("Confirmed");

    const listRes = await request(app).get("/api/products");
    expect(listRes.body[0].stock).toBe(2);

    const ordersRes = await request(app).get("/api/orders");
    expect(ordersRes.status).toBe(200);
    expect(ordersRes.body).toHaveLength(1);
  });

  test("POST /api/orders returns 400 when stock is insufficient", async () => {
    const prod = await request(app).post("/api/products").send({
      name: "USB-C Hub",
      price: 30,
      stock: 1,
    });

    const res = await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: 3 });

    expect(res.status).toBe(400);
    expect(res.body.detail).toBe("Insufficient stock available");
  });

  test("POST /api/orders returns 404 for unknown product", async () => {
    const fakeId = new mongoose.Types.ObjectId().toString();
    const res = await request(app)
      .post("/api/orders")
      .send({ productId: fakeId, quantity: 1 });

    expect(res.status).toBe(404);
  });

  test("POST /api/orders rejects negative or zero quantity with 422", async () => {
    const prod = await request(app).post("/api/products").send({
      name: "Pen",
      price: 5,
      stock: 10,
    });

    const res = await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: -3 });

    expect(res.status).toBe(422);
  });

  test("20 concurrent orders against stock of 5: exactly 5 succeed, 0 oversell", async () => {
    const prod = await request(app).post("/api/products").send({
      name: "Limited Edition GPU",
      price: 500,
      stock: 5,
    });
    const productId = prod.body._id;

    const requests = Array.from({ length: 20 }, () =>
      request(app).post("/api/orders").send({ productId, quantity: 1 })
    );

    const responses = await Promise.all(requests);
    const statuses = responses.map((r) => r.status);

    const successes = statuses.filter((s) => s === 201).length;
    const failures = statuses.filter((s) => s === 400).length;

    expect(successes).toBe(5);
    expect(failures).toBe(15);

    const updatedProd = await Product.findById(productId);
    expect(updatedProd.stock).toBe(0);

    const orderCount = await Order.countDocuments({ productId });
    expect(orderCount).toBe(5);
  });
});

describe("Redis Caching & Rate Limiting", () => {
  test("GET /api/products caches in Redis and invalidates on order", async () => {
    const fakeRedis = createFakeRedis();
    setRedisClient(fakeRedis);

    const prod = await request(app).post("/api/products").send({
      name: "Cached Item",
      price: 15,
      stock: 10,
    });

    const firstGet = await request(app).get("/api/products");
    expect(firstGet.status).toBe(200);
    expect(firstGet.headers["x-cache"]).toBe("MISS");

    const secondGet = await request(app).get("/api/products");
    expect(secondGet.status).toBe(200);
    expect(secondGet.headers["x-cache"]).toBe("HIT");
    expect(secondGet.body[0].stock).toBe(10);

    // Placing an order invalidates the cached product list
    await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: 3 });

    const thirdGet = await request(app).get("/api/products");
    expect(thirdGet.headers["x-cache"]).toBe("MISS");
    expect(thirdGet.body[0].stock).toBe(7);
  });

  test("POST /api/orders enforces Redis rate limit (429)", async () => {
    const fakeRedis = createFakeRedis();
    setRedisClient(fakeRedis);
    process.env.RATE_LIMIT_MAX = "2";

    const prod = await request(app).post("/api/products").send({
      name: "Rate Limited Item",
      price: 10,
      stock: 10,
    });

    const r1 = await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: 1 });
    const r2 = await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: 1 });
    const r3 = await request(app)
      .post("/api/orders")
      .send({ productId: prod.body._id, quantity: 1 });

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(429);
  });
});

describe("Admin API Key Protection", () => {
  test("blocks product writes without valid X-Admin-Key when ADMIN_API_KEY is set", async () => {
    process.env.ADMIN_API_KEY = "super-secret-key";

    const noKey = await request(app).post("/api/products").send({
      name: "Locked Product",
      price: 50,
      stock: 5,
    });
    expect(noKey.status).toBe(401);

    const verifyFail = await request(app)
      .post("/api/admin/verify")
      .set("X-Admin-Key", "wrong-key");
    expect(verifyFail.status).toBe(401);

    const verifyOk = await request(app)
      .post("/api/admin/verify")
      .set("X-Admin-Key", "super-secret-key");
    expect(verifyOk.status).toBe(200);

    const created = await request(app)
      .post("/api/products")
      .set("X-Admin-Key", "super-secret-key")
      .send({
        name: "Protected Product",
        price: 50,
        stock: 5,
      });
    expect(created.status).toBe(201);

    const patchNoKey = await request(app)
      .patch(`/api/products/${created.body._id}/stock`)
      .send({ delta: 2 });
    expect(patchNoKey.status).toBe(401);

    const deleteNoKey = await request(app).delete(
      `/api/products/${created.body._id}`
    );
    expect(deleteNoKey.status).toBe(401);
  });
});
