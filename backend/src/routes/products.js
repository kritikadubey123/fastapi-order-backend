const express = require("express");
const mongoose = require("mongoose");
const Product = require("../models/Product");
const { getCache, setCache, invalidatePrefix } = require("../config/redis");
const { requireAdminKey } = require("../middleware/adminAuth");

const router = express.Router();
const CACHE_PREFIX = "products:list:";

/**
 * GET /api/products
 * List products with pagination and optional search, cached in Redis.
 */
router.get("/", async (req, res, next) => {
  try {
    const skip = Math.max(0, parseInt(req.query.skip ?? "0", 10) || 0);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(req.query.limit ?? "50", 10) || 50)
    );
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

    const cacheKey = `${CACHE_PREFIX}${skip}:${limit}:${search}`;
    const cached = await getCache(cacheKey);
    if (cached) {
      res.setHeader("X-Cache", "HIT");
      return res.json(cached);
    }

    const filter = search
      ? {
          $or: [
            { name: { $regex: search, $options: "i" } },
            { description: { $regex: search, $options: "i" } },
          ],
        }
      : {};

    const products = await Product.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const ttl = Number(process.env.PRODUCTS_CACHE_TTL_SEC ?? 60);
    await setCache(cacheKey, products, ttl);
    res.setHeader("X-Cache", "MISS");
    return res.json(products);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/products
 * Create a new product and invalidate the product list cache.
 */
router.post("/", requireAdminKey, async (req, res, next) => {
  try {
    const { name, description = "", price, stock } = req.body;

    if (!name || typeof name !== "string" || !name.trim()) {
      return res.status(400).json({ detail: "Product name is required" });
    }
    if (typeof price !== "number" || Number.isNaN(price) || price < 0) {
      return res.status(400).json({ detail: "Price must be a non-negative number" });
    }
    if (!Number.isInteger(stock) || stock < 0) {
      return res.status(400).json({ detail: "Stock must be a non-negative integer" });
    }

    const product = await Product.create({
      name: name.trim(),
      description: typeof description === "string" ? description.trim() : "",
      price,
      stock,
    });

    await invalidatePrefix(CACHE_PREFIX);
    return res.status(201).json(product);
  } catch (err) {
    return next(err);
  }
});

/**
 * PATCH /api/products/:id/stock
 * Update stock level (either absolute `stock` or relative `delta`) for Admin view.
 */
router.patch("/:id/stock", requireAdminKey, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ detail: "Invalid product ID" });
    }

    const { stock, delta } = req.body;
    let updated = null;

    if (stock !== undefined) {
      if (!Number.isInteger(stock) || stock < 0) {
        return res
          .status(400)
          .json({ detail: "Stock must be a non-negative integer" });
      }
      updated = await Product.findByIdAndUpdate(
        id,
        { $set: { stock } },
        { new: true, runValidators: true }
      );
    } else if (delta !== undefined) {
      if (!Number.isInteger(delta)) {
        return res.status(400).json({ detail: "Delta must be an integer" });
      }
      const filter =
        delta < 0 ? { _id: id, stock: { $gte: Math.abs(delta) } } : { _id: id };
      updated = await Product.findOneAndUpdate(
        filter,
        { $inc: { stock: delta } },
        { new: true, runValidators: true }
      );
      if (!updated) {
        const exists = await Product.exists({ _id: id });
        if (!exists) {
          return res.status(404).json({ detail: "Product not found" });
        }
        return res.status(400).json({ detail: "Stock cannot become negative" });
      }
    } else {
      return res
        .status(400)
        .json({ detail: "Provide either 'stock' or 'delta'" });
    }

    if (!updated) {
      return res.status(404).json({ detail: "Product not found" });
    }

    await invalidatePrefix(CACHE_PREFIX);
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
});

/**
 * DELETE /api/products/:id
 * Remove a product from inventory.
 */
router.delete("/:id", requireAdminKey, async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ detail: "Invalid product ID" });
    }

    const deleted = await Product.findByIdAndDelete(id);
    if (!deleted) {
      return res.status(404).json({ detail: "Product not found" });
    }

    await invalidatePrefix(CACHE_PREFIX);
    return res.json({ deleted: true, id });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
