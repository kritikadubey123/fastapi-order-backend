import pytest
from concurrent.futures import ThreadPoolExecutor
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from database import Base, get_db
from main import app

# Use an in-memory SQLite database for fast, isolated testing
SQLALCHEMY_DATABASE_URL = "sqlite:///:memory:"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL,
    connect_args={"check_same_thread": False},
    poolclass=StaticPool,
)
TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)


def override_get_db():
    try:
        db = TestingSessionLocal()
        yield db
    finally:
        db.close()


app.dependency_overrides[get_db] = override_get_db
client = TestClient(app)


@pytest.fixture(autouse=True)
def setup_database():
    """Create tables before each test and drop them afterward."""
    Base.metadata.create_all(bind=engine)
    yield
    Base.metadata.drop_all(bind=engine)


def test_create_product():
    """Test successful product creation."""
    response = client.post(
        "/products/",
        json={"name": "Wireless Mouse", "description": "Ergonomic mouse", "price": 25.50, "stock": 10},
    )
    assert response.status_code == 201
    data = response.json()
    assert data["name"] == "Wireless Mouse"
    assert "id" in data


def test_get_products():
    """Test retrieving product listings with pagination."""
    client.post(
        "/products/",
        json={"name": "Mechanical Keyboard", "description": "RGB switches", "price": 75.0, "stock": 5},
    )
    response = client.get("/products/")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["name"] == "Mechanical Keyboard"


def test_create_order_success():
    """Test placing an order successfully."""
    prod_resp = client.post(
        "/products/",
        json={"name": "Gaming Monitor", "description": "144Hz 1080p", "price": 200.0, "stock": 4},
    )
    prod_id = prod_resp.json()["id"]
    response = client.post("/orders/", json={"product_id": prod_id, "quantity": 2})
    assert response.status_code == 201
    data = response.json()
    assert data["total_price"] == 400.0
    assert data["status"] == "Confirmed"


def test_create_order_insufficient_stock():
    """Test ordering more than available stock raises a 400 error."""
    prod_resp = client.post(
        "/products/",
        json={"name": "USB-C Hub", "description": "Multiport adapter", "price": 30.0, "stock": 1},
    )
    prod_id = prod_resp.json()["id"]
    response = client.post("/orders/", json={"product_id": prod_id, "quantity": 3})
    assert response.status_code == 400
    assert response.json()["detail"] == "Insufficient stock available"


def test_order_unknown_product_returns_404():
    """Ordering a product that does not exist returns 404."""
    response = client.post("/orders/", json={"product_id": 9999, "quantity": 1})
    assert response.status_code == 404


def test_order_negative_quantity_rejected():
    """A negative quantity must be refused, not added to stock."""
    prod_id = client.post("/products/", json={"name": "Pen", "price": 5.0, "stock": 10}).json()["id"]
    response = client.post("/orders/", json={"product_id": prod_id, "quantity": -3})
    assert response.status_code == 422


def test_order_reduces_stock():
    """After an order, the product's stock goes down by the ordered quantity."""
    prod_id = client.post("/products/", json={"name": "Lamp", "price": 20.0, "stock": 10}).json()["id"]
    client.post("/orders/", json={"product_id": prod_id, "quantity": 4})
    products = client.get("/products/").json()
    assert products[0]["stock"] == 6


def test_concurrent_orders_do_not_oversell(tmp_path):
    """20 simultaneous buyers, stock of 5: exactly 5 succeed, nothing oversells."""
    # Needs a real file database: the shared in-memory one above uses a single
    # connection, so it cannot show real concurrency.
    file_engine = create_engine(
        f"sqlite:///{tmp_path / 'concurrency.db'}",
        connect_args={"check_same_thread": False, "timeout": 30},
    )
    Base.metadata.create_all(bind=file_engine)
    FileSession = sessionmaker(autocommit=False, autoflush=False, bind=file_engine)

    def override_file_db():
        db = FileSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_file_db
    try:
        prod_id = client.post("/products/", json={"name": "Limited", "price": 10.0, "stock": 5}).json()["id"]

        def buy(_):
            return client.post("/orders/", json={"product_id": prod_id, "quantity": 1}).status_code

        with ThreadPoolExecutor(max_workers=20) as pool:
            codes = list(pool.map(buy, range(20)))

        assert codes.count(201) == 5      # exactly the stock that existed
        assert codes.count(400) == 15     # everyone else is refused
        assert client.get("/products/").json()[0]["stock"] == 0
    finally:
        app.dependency_overrides[get_db] = override_get_db
        file_engine.dispose()