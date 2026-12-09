# Store Inventory & Order Platform (MERN + Redis)

A full-stack **MERN** (MongoDB, Express, React, Node.js) + **Redis** inventory and order management platform with atomic stock deduction to prevent overselling under concurrent load.

> Originally prototyped in FastAPI & SQLAlchemy (legacy files preserved in the repository root), this version ports the atomic conditional update pattern to MongoDB, adds Redis caching and rate limiting, and includes a full React + Vite storefront and admin dashboard.

## Tech Stack

- **Frontend:** React 19, Vite (`frontend/`)
- **Backend:** Node.js, Express, Mongoose (`backend/`)
- **Database:** MongoDB (atomic `findOneAndUpdate` with `stock >= quantity` and `$inc`)
- **Cache & Rate Limiting:** Redis (`ioredis`) — caches `GET /api/products` (`X-Cache: HIT/MISS`) and rate-limits `POST /api/orders`
- **Testing:** Jest, Supertest, `mongodb-memory-server` (real MongoDB concurrency tests)
- **Deployment Ready:** `render.yaml` (Render), `frontend/vercel.json` (Vercel), `docker-compose.mern.yml`

## Key Engineering Highlights

1. **Zero-Oversell Atomic Stock Deduction (`POST /api/orders`)**
   - Uses a single atomic `Product.findOneAndUpdate({ _id: productId, stock: { $gte: quantity } }, { $inc: { stock: -quantity } }, { new: true })`.
   - Verified by a **20-parallel-request concurrency test** against a real MongoDB instance (`stock = 5` -> `5` orders return `201`, `15` return `400`, final stock = `0`).
2. **Redis Caching & Rate Limiting**
   - `GET /api/products` caches responses in Redis (`X-Cache: HIT/MISS`) and invalidates automatically on product creation, stock updates, deletion, or order placement.
   - `POST /api/orders` enforces a per-IP Redis rate limit (`429 Too Many Requests` when exceeded), failing open if Redis is not configured.
3. **Full-Stack React UI**
   - **Storefront & Cart:** Searchable product catalog, live stock badges, quick "Buy Now", and multi-item Cart checkout.
   - **Orders History:** Real-time order log with status and total price.
   - **Admin Stock View:** Create products, restock/adjust inventory (`-1`, `+5`, `+20`), and delete items.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Service, MongoDB, and Redis health check |
| `GET` | `/api/products` | List products (`?skip=0&limit=50&search=...`) with Redis cache |
| `POST` | `/api/products` | Create a new product |
| `PATCH` | `/api/products/:id/stock` | Set (`stock`) or adjust (`delta`) product stock |
| `DELETE` | `/api/products/:id` | Delete a product |
| `GET` | `/api/orders` | List orders (`?skip=0&limit=50`) |
| `POST` | `/api/orders` | Place an order with atomic stock deduction |

## Local Development

### Option 1: Docker Compose (MongoDB + Redis + Backend) + Frontend
```bash
docker compose -f docker-compose.mern.yml up --build -d
cd frontend
npm install
npm run dev
```
Open `http://localhost:5173`.

### Option 2: Run Backend & Frontend Locally
1. **Backend:**
   ```bash
   cd backend
   cp .env.example .env   # set MONGODB_URI (and optional REDIS_URL)
   npm install
   npm run dev
   ```
2. **Frontend:**
   ```bash
   cd frontend
   cp .env.example .env   # VITE_API_URL=http://localhost:5000
   npm install
   npm run dev
   ```

## Running Tests (Jest + Supertest + MongoDB Memory Server)
```bash
cd backend
npm test
```

## Free-Tier Deployment Guide

1. **MongoDB Atlas (Database):**
   - Create a free M0 cluster on [MongoDB Atlas](https://www.mongodb.com/atlas), allow network access (`0.0.0.0/0` for Render), and copy your connection string (`MONGODB_URI`).
2. **Upstash (Redis, optional but recommended):**
   - Create a free Redis database on [Upstash](https://upstash.com/) and copy the `rediss://...` URL (`REDIS_URL`).
3. **Render (Backend API):**
   - Create a **New Blueprint** or **Web Service** on [Render](https://render.com/) connected to your GitHub repo (`render.yaml` is pre-configured with `rootDir: backend`).
   - Set environment variables: `MONGODB_URI`, `REDIS_URL`, and `CORS_ORIGIN` (your Vercel URL).
4. **Vercel (Frontend):**
   - Import the repo on [Vercel](https://vercel.com/), set **Root Directory** to `frontend`, and add environment variable `VITE_API_URL` pointing to your Render backend URL (e.g. `https://store-inventory-api.onrender.com`).
