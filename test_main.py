import os
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from config import settings
from database import Base, get_db
from main import app, limiter

SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    db = TestingSessionLocal()
    try:
        yield db
    finally:
        db.close()


app.dependency_overrides[get_db] = override_get_db
client = TestClient(app)


@pytest.fixture(autouse=True)
def setup_database():
    """Create tables before each test and drop them afterward."""
    limiter.reset()
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)


def test_health_check():
    """GET /health reports database connectivity."""
    response = client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "database": "connected"}


def test_create_product():
    """Test successful product creation with Decimal price."""
    response = client.post(
        "/products/",
        json={
            "name": "Wireless Mouse",
            "description": "Ergonomic mouse",
            "price": "25.50",
            "stock": 10,
        },
    )
    assert response.status_code == 201
    data = response.json()
    assert data["name"] == "Wireless Mouse"
    assert Decimal(str(data["price"])) == Decimal("25.50")
    assert "id" in data


def test_create_product_invalid_price_rejected():
    """Price <= 0 must be rejected with 422."""
    response = client.post(
        "/products/",
        json={"name": "Freebie", "price": "0.00", "stock": 5},
    )
    assert response.status_code == 422


def test_get_products_pagination():
    """Test retrieving product listings with skip/limit pagination."""
    for idx in range(3):
        client.post(
            "/products/",
            json={"name": f"Item {idx}", "price": "10.00", "stock": 5},
        )

    page = client.get("/products/?skip=1&limit=2")
    assert page.status_code == 200
    assert len(page.json()) == 2

    invalid_limit = client.get("/products/?limit=101")
    assert invalid_limit.status_code == 422


def test_get_product_by_id_and_404():
    """GET /products/{id} returns product or 404 when missing."""
    created = client.post(
        "/products/",
        json={"name": "Desk Lamp", "price": "22.00", "stock": 4},
    ).json()

    ok = client.get(f"/products/{created['id']}")
    assert ok.status_code == 200
    assert ok.json()["name"] == "Desk Lamp"

    missing = client.get("/products/99999")
    assert missing.status_code == 404


def test_update_and_delete_product():
    """PUT, PATCH, and DELETE /products/{id} work and return 404 when missing."""
    prod_id = client.post(
        "/products/",
        json={"name": "Keyboard", "price": "50.00", "stock": 3},
    ).json()["id"]

    patched = client.patch(f"/products/{prod_id}", json={"stock": 8})
    assert patched.status_code == 200
    assert patched.json()["stock"] == 8

    replaced = client.put(
        f"/products/{prod_id}",
        json={"name": "Mech Keyboard", "description": "Tactile", "price": "75.00", "stock": 12},
    )
    assert replaced.status_code == 200
    assert replaced.json()["name"] == "Mech Keyboard"

    deleted = client.delete(f"/products/{prod_id}")
    assert deleted.status_code == 200
    assert deleted.json()["deleted"] is True

    assert client.get(f"/products/{prod_id}").status_code == 404


def test_create_order_success():
    """Test placing an order successfully."""
    prod_id = client.post(
        "/products/",
        json={"name": "Gaming Monitor", "description": "144Hz 1080p", "price": "200.00", "stock": 4},
    ).json()["id"]
    response = client.post("/orders/", json={"product_id": prod_id, "quantity": 2})
    assert response.status_code == 201
    data = response.json()
    assert Decimal(str(data["total_price"])) == Decimal("400.00")
    assert data["status"] == "Confirmed"


def test_create_order_insufficient_stock():
    """Test ordering more than available stock returns 400 with remaining count."""
    prod_id = client.post(
        "/products/",
        json={"name": "USB-C Hub", "description": "Multiport adapter", "price": "30.00", "stock": 1},
    ).json()["id"]
    response = client.post("/orders/", json={"product_id": prod_id, "quantity": 3})
    assert response.status_code == 400
    assert response.json()["detail"] == "Insufficient stock available (only 1 left)"


def test_order_unknown_product_returns_404():
    """Ordering a product that does not exist returns 404."""
    response = client.post("/orders/", json={"product_id": 9999, "quantity": 1})
    assert response.status_code == 404


def test_order_negative_and_zero_quantity_rejected():
    """Zero or negative quantity must be refused with 422."""
    prod_id = client.post(
        "/products/", json={"name": "Pen", "price": "5.00", "stock": 10}
    ).json()["id"]
    assert client.post("/orders/", json={"product_id": prod_id, "quantity": -3}).status_code == 422
    assert client.post("/orders/", json={"product_id": prod_id, "quantity": 0}).status_code == 422


def test_order_reduces_stock_across_multiple_orders():
    """Stock decreases accurately after multiple sequential orders."""
    prod_id = client.post(
        "/products/", json={"name": "Lamp", "price": "20.00", "stock": 10}
    ).json()["id"]
    assert client.post("/orders/", json={"product_id": prod_id, "quantity": 4}).status_code == 201
    assert client.post("/orders/", json={"product_id": prod_id, "quantity": 3}).status_code == 201
    assert client.get(f"/products/{prod_id}").json()["stock"] == 3


def test_get_orders_pagination_and_by_id():
    """GET /orders/ supports pagination and GET /orders/{id} returns 200 or 404."""
    prod_id = client.post(
        "/products/", json={"name": "Cable", "price": "10.00", "stock": 10}
    ).json()["id"]
    o1 = client.post("/orders/", json={"product_id": prod_id, "quantity": 1}).json()
    client.post("/orders/", json={"product_id": prod_id, "quantity": 2})

    page = client.get("/orders/?skip=0&limit=1")
    assert page.status_code == 200
    assert len(page.json()) == 1

    single = client.get(f"/orders/{o1['id']}")
    assert single.status_code == 200
    assert single.json()["id"] == o1["id"]

    assert client.get("/orders/99999").status_code == 404


def test_admin_api_key_protection(monkeypatch):
    """When ADMIN_API_KEY is set, product write routes require X-API-Key."""
    monkeypatch.setattr(settings, "admin_api_key", "secret-123")

    no_key = client.post(
        "/products/", json={"name": "Locked", "price": "10.00", "stock": 1}
    )
    assert no_key.status_code == 401

    with_key = client.post(
        "/products/",
        headers={"X-API-Key": "secret-123"},
        json={"name": "Unlocked", "price": "10.00", "stock": 1},
    )
    assert with_key.status_code == 201


def test_concurrent_orders_do_not_oversell(tmp_path):
    """20 simultaneous buyers, stock of 5: exactly 5 succeed, nothing oversells."""
    ci_db_url = os.getenv("TEST_DATABASE_URL")
    if ci_db_url:
        if ci_db_url.startswith("postgres://"):
            ci_db_url = ci_db_url.replace("postgres://", "postgresql+psycopg2://", 1)
        elif ci_db_url.startswith("postgresql://"):
            ci_db_url = ci_db_url.replace("postgresql://", "postgresql+psycopg2://", 1)
        conc_engine = create_engine(ci_db_url)
    else:
        conc_engine = create_engine(
            f"sqlite:///{tmp_path / 'concurrency.db'}",
            connect_args={"check_same_thread": False, "timeout": 30},
        )

    Base.metadata.create_all(bind=conc_engine)
    ConcSession = sessionmaker(autocommit=False, autoflush=False, bind=conc_engine)

    def override_conc_db():
        db = ConcSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_conc_db
    try:
        prod_id = client.post(
            "/products/",
            json={"name": "Limited", "price": "10.00", "stock": 5},
        ).json()["id"]

        def buy(_):
            return client.post(
                "/orders/", json={"product_id": prod_id, "quantity": 1}
            ).status_code

        with ThreadPoolExecutor(max_workers=20) as pool:
            codes = list(pool.map(buy, range(20)))

        assert codes.count(201) == 5
        assert codes.count(400) == 15
        assert client.get(f"/products/{prod_id}").json()["stock"] == 0
    finally:
        app.dependency_overrides[get_db] = override_get_db
        Base.metadata.drop_all(bind=conc_engine)
        conc_engine.dispose()
