import logging
from contextlib import asynccontextmanager
from decimal import Decimal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request, status
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from slowapi import Limiter, _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded
from slowapi.util import get_remote_address
from sqlalchemy import text
from sqlalchemy.orm import Session

import models
from config import settings
from database import SessionLocal, get_db

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger("store_api")

limiter = Limiter(key_func=get_remote_address)


def seed_demo_products(db: Session) -> int:
    """Insert demo products if the catalog is empty."""
    if db.query(models.Product).count() > 0:
        return 0
    demo = [
        models.Product(
            name="Wireless Mechanical Keyboard",
            description="Hot-swappable tactile switches, USB-C + Bluetooth",
            price=Decimal("89.99"),
            stock=12,
        ),
        models.Product(
            name="Ergonomic Wireless Mouse",
            description="Silent clicks, 4000 DPI optical sensor",
            price=Decimal("34.50"),
            stock=20,
        ),
        models.Product(
            name="27-inch 144Hz Gaming Monitor",
            description="1080p IPS panel, 1ms response time",
            price=Decimal("219.00"),
            stock=4,
        ),
    ]
    db.add_all(demo)
    db.commit()
    return len(demo)


@asynccontextmanager
async def lifespan(_: FastAPI):
    if settings.seed_demo:
        db = SessionLocal()
        try:
            inserted = seed_demo_products(db)
            if inserted:
                logger.info("Seeded %d demo products", inserted)
        except Exception as exc:
            logger.warning("Skipping demo seed on startup: %s", exc)
        finally:
            db.close()
    yield


app = FastAPI(
    title="Store Inventory & Order Management API",
    version="1.1.0",
    description="A concurrency-safe REST API backend built with FastAPI, SQLAlchemy, Alembic, and PostgreSQL.",
    lifespan=lifespan,
)
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)


@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


def require_admin_key(x_api_key: str | None = Header(default=None)):
    """Enforce X-API-Key on write endpoints when ADMIN_API_KEY is configured."""
    if settings.admin_api_key and x_api_key != settings.admin_api_key:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or missing API key",
        )


# --- Pydantic Schemas ---
class ProductCreate(BaseModel):
    name: str = Field(min_length=1)
    description: str | None = None
    price: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    stock: int = Field(ge=0)


class ProductUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1)
    description: str | None = None
    price: Decimal | None = Field(default=None, gt=0, max_digits=10, decimal_places=2)
    stock: int | None = Field(default=None, ge=0)


class ProductResponse(ProductCreate):
    id: int
    model_config = ConfigDict(from_attributes=True)


class OrderCreate(BaseModel):
    product_id: int
    quantity: int = Field(gt=0)


class OrderResponse(BaseModel):
    id: int
    product_id: int
    quantity: int
    total_price: Decimal
    status: str
    model_config = ConfigDict(from_attributes=True)


# --- Health Endpoint ---
@app.get("/health", tags=["Health"])
def health_check(db: Session = Depends(get_db)):
    """Verify API and database connectivity."""
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ok", "database": "connected"}
    except Exception as exc:
        logger.error("Health check failed: %s", exc)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Database unavailable",
        )


# --- Product Endpoints ---
@app.post(
    "/products/",
    response_model=ProductResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_admin_key)],
)
def create_product(product: ProductCreate, db: Session = Depends(get_db)):
    """Add a new product to the inventory catalog."""
    db_product = models.Product(**product.model_dump())
    db.add(db_product)
    db.commit()
    db.refresh(db_product)
    logger.info("Created product id=%s name=%s", db_product.id, db_product.name)
    return db_product


@app.get("/products/", response_model=list[ProductResponse])
def get_products(
    skip: int = Query(0, ge=0),
    limit: int = Query(10, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Retrieve products with pagination support."""
    return db.query(models.Product).offset(skip).limit(limit).all()


@app.get("/products/{product_id}", response_model=ProductResponse)
def get_product(product_id: int, db: Session = Depends(get_db)):
    """Retrieve a single product by ID."""
    product = db.query(models.Product).filter(models.Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    return product


@app.put(
    "/products/{product_id}",
    response_model=ProductResponse,
    dependencies=[Depends(require_admin_key)],
)
def replace_product(
    product_id: int, payload: ProductCreate, db: Session = Depends(get_db)
):
    """Fully update an existing product."""
    product = db.query(models.Product).filter(models.Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    for field, value in payload.model_dump().items():
        setattr(product, field, value)
    db.commit()
    db.refresh(product)
    return product


@app.patch(
    "/products/{product_id}",
    response_model=ProductResponse,
    dependencies=[Depends(require_admin_key)],
)
def update_product(
    product_id: int, payload: ProductUpdate, db: Session = Depends(get_db)
):
    """Partially update an existing product."""
    product = db.query(models.Product).filter(models.Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(product, field, value)
    db.commit()
    db.refresh(product)
    return product


@app.delete(
    "/products/{product_id}",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_admin_key)],
)
def delete_product(product_id: int, db: Session = Depends(get_db)):
    """Delete a product from the catalog."""
    product = db.query(models.Product).filter(models.Product.id == product_id).first()
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")
    db.delete(product)
    db.commit()
    return {"deleted": True, "id": product_id}


# --- Order Endpoints ---
@app.post(
    "/orders/",
    response_model=OrderResponse,
    status_code=status.HTTP_201_CREATED,
)
@limiter.limit(settings.rate_limit)
def create_order(
    request: Request, order: OrderCreate, db: Session = Depends(get_db)
):
    """Place an order. Stock is deducted with one atomic conditional UPDATE,
    so concurrent requests can never oversell."""
    product = (
        db.query(models.Product)
        .filter(models.Product.id == order.product_id)
        .first()
    )
    if not product:
        raise HTTPException(status_code=404, detail="Product not found")

    # Deduct stock only if enough remains, in a single atomic statement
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
    if updated == 0:
        db.rollback()
        db.refresh(product)
        raise HTTPException(
            status_code=400,
            detail=f"Insufficient stock available (only {product.stock} left)",
        )

    total_price = (Decimal(product.price) * order.quantity).quantize(Decimal("0.01"))
    new_order = models.Order(
        product_id=order.product_id,
        quantity=order.quantity,
        total_price=total_price,
        status="Confirmed",
    )
    db.add(new_order)
    db.commit()
    db.refresh(new_order)
    logger.info(
        "Order id=%s product_id=%s qty=%s",
        new_order.id,
        new_order.product_id,
        new_order.quantity,
    )
    return new_order


@app.get("/orders/", response_model=list[OrderResponse])
def get_orders(
    skip: int = Query(0, ge=0),
    limit: int = Query(10, ge=1, le=100),
    db: Session = Depends(get_db),
):
    """Retrieve customer orders with pagination support."""
    return db.query(models.Order).offset(skip).limit(limit).all()


@app.get("/orders/{order_id}", response_model=OrderResponse)
def get_order(order_id: int, db: Session = Depends(get_db)):
    """Retrieve a single order by ID."""
    order = db.query(models.Order).filter(models.Order.id == order_id).first()
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
    return order
