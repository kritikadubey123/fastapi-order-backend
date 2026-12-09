from database import SessionLocal
from main import seed_demo_products

if __name__ == "__main__":
    db = SessionLocal()
    try:
        count = seed_demo_products(db)
        print(f"Seeded {count} demo products.")
    finally:
        db.close()
