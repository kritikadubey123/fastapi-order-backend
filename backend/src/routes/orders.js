const express = require("express");
const mongoose = require("mongoose");
const Product = require("../models/Product");
const Order = require("../models/Order");
const { invalidatePrefix } = require("../config/redis");
const { orderRateLimiter } = require("../middleware/rateLimit");

const router = express.Router();

/**
 * POST /api/orders
 * Atomically deducts stock using MongoDB findOneAndUpdate with stock >= quantity
 * so concurrent requests can never oversell.
 */
router.post("/", orderRateLimiter(), async (req, res, next) => {
  try {
    const { productId, quantity } = req.body;

    if (!productId || !mongoose.Types.ObjectId.isValid(productId)) {
      return res.status(400).json({ detail: "Valid productId is required" });
    }

    if (!Number.isInteger(quantity) || quantity <= 0) {
      return res
        .status(422)
        .json({ detail: "Quantity must be a positive integer" });
    }

    const updatedProduct = await Product.findOneAndUpdate(
      { _id: productId, stock: { $gte: quantity } },
      { $inc: { stock: -quantity } },
      { new: true }
    );

    if (!updatedProduct) {
      const exists = await Product.exists({ _id: productId });
      if (!exists) {
        return res.status(404).json({ detail: "Product not found" });
      }
      return res.status(400).json({ detail: "Insufficient stock available" });
    }

    const totalPrice = Number((updatedProduct.price * quantity).toFixed(2));
    const order = await Order.create({
      productId: updatedProduct._id,
      productName: updatedProduct.name,
      quantity,
      totalPrice,
      status: "Confirmed",
    });

    await invalidatePrefix("products:list:");
    return res.status(201).json(order);
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/orders
 * List orders with pagination, newest first.
 */
router.get("/", async (req, res, next) => {
  try {
    const skip = Math.max(0, parseInt(req.query.skip ?? "0", 10) || 0);
    const limit = Math.min(
      100,
      Math.max(1, parseInt(req.query.limit ?? "50", 10) || 50)
    );

    const orders = await Order.find()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    return res.json(orders);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
