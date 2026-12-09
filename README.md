# Store Inventory & Order Management API

[![CI](https://github.com/kritikadubey123/fastapi-order-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/kritikadubey123/fastapi-order-backend/actions/workflows/ci.yml)

A concurrency-safe REST API backend built with **FastAPI**, **SQLAlchemy**, **Alembic**, and **PostgreSQL** for managing retail inventory and processing customer orders without overselling.

> **Live Demo:** *(Add your Render URL here once deployed, e.g. `https://fastapi-order-backend.onrender.com/docs` — note: free-tier instances sleep after inactivity, so the first load may take 30–60 seconds.)*

## Tech Stack

- **Framework:** FastAPI (Python 3.11+)
- **Database & ORM:** PostgreSQL / SQLite, SQLAlchemy 2.x, Alembic migrations
- **Validation & Config:** Pydantic v2 (`Decimal` currency precision), `pydantic-settings`
- **Rate Limiting:** `slowapi` on `POST /orders/`
- **Testing:** Pytest + `pytest-cov` (**14 tests passing, 88% coverage**)
- **DevOps & CI:** Docker (non-root `python:3.11-slim`), Docker Compose (API + Postgres 16), GitHub Actions

## Architecture

```mermaid
flowchart LR
    Client["Client / Swagger /docs"] --> API["FastAPI + slowapi"]
    API -->|"Atomic UPDATE (stock >= qty)"| DB[("PostgreSQL / SQLite")]
    API -->|"Alembic Migrations"| DB
```

## How I Prevent Overselling

A naive `SELECT stock` followed by `UPDATE stock = stock - qty` has a race condition: two concurrent buyers can both read `stock = 1`, both pass the check, and oversell into `-1`.

Instead, `POST /orders/` performs **one atomic conditional `UPDATE`** at the database layer:

```python
updated = (
    db.query(models.Product)
    .filter(
        models.Product.id == order.product_id,
        models.Product.stock >= order.quantity,
    )
    .update(
        {models.Product.stock: models.Product.stock - order.quantity},
        synchronize_session=False,
    )
)
```

If `updated == 0`, the transaction rolls back and returns `400 Insufficient stock available (only X left)`. This is verified by `test_concurrent_orders_do_not_oversell` in `test_main.py`, which fires **20 parallel requests** against a stock of **5** via `ThreadPoolExecutor` and asserts exactly **5** `201`s, **15** `400`s, and a final stock of **0**.

## API Endpoints

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/health` | Health check (`SELECT 1` DB probe) |
| `POST` | `/products/` | Create a product (`X-API-Key` optional if `ADMIN_API_KEY` set) |
| `GET` | `/products/` | List products (`?skip=0&limit=10`, max `100`) |
| `GET` | `/products/{id}` | Get a product by ID |
| `PUT` | `/products/{id}` | Replace a product |
| `PATCH` | `/products/{id}` | Partially update a product |
| `DELETE` | `/products/{id}` | Delete a product |
| `POST` | `/orders/` | Place an order (atomic stock deduction + rate limited) |
| `GET` | `/orders/` | List orders (`?skip=0&limit=10`, max `100`) |
| `GET` | `/orders/{id}` | Get an order by ID |

## Running Locally

### 1. Virtual Environment
```bash
git clone https://github.com/kritikadubey123/fastapi-order-backend.git
cd fastapi-order-backend
python -m venv .venv
# Windows: .venv\Scripts\activate  |  macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
alembic upgrade head
python seed.py   # optional: inserts 3 demo products
uvicorn main:app --reload
```
Open Swagger UI at `http://127.0.0.1:8000/docs`.

### 2. Docker Compose (API + PostgreSQL 16)
```bash
docker compose up --build
```

## Running Tests
```bash
pytest --cov=. --cov-report=term-missing -v
```

## Example `curl` Requests

```bash
# Health check
curl http://127.0.0.1:8000/health

# Create a product
curl -X POST http://127.0.0.1:8000/products/ \
  -H "Content-Type: application/json" \
  -d '{"name":"Mechanical Keyboard","description":"RGB switches","price":"75.00","stock":5}'

# Place an order
curl -X POST http://127.0.0.1:8000/orders/ \
  -H "Content-Type: application/json" \
  -d '{"product_id":1,"quantity":2}'
```
