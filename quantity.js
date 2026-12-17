
const express = require("express");
const router = express.Router();
const db = require("./db");
const authenticateToken = require("./auth_middleware");

// ==========================================
// UPDATE SHOPPING CART QUANTITY
// POST /api/quantity
// CUSTOMER ONLY
// ==========================================

router.put("/", authenticateToken, async (req, res) => {
    try {

        const CUSTOMER_ID = req.user.CUSTOMER_ID;
        const USER_ID = req.user.USER_ID || req.user.sub;

        const { CART_ID, ACTION } = req.body;

        // VALIDATION
        if (!CART_ID || !ACTION) {
            return res.status(400).json({
                success: false,
                message: "CART_ID and ACTION are required"
            });
        }

        if (!["INCREASE", "DECREASE"].includes(ACTION)) {
            return res.status(400).json({
                success: false,
                message: "ACTION must be INCREASE or DECREASE"
            });
        }

        // EXECUTE STORED PROCEDURE
        const [result] = await db.query(
            "CALL sp_o_shopping_cart_quantity_update(?, ?, ?, ?)",
            [
                CART_ID,
                CUSTOMER_ID,
                ACTION,
                USER_ID
            ]
        );

        const data = result[0][0];

        return res.status(200).json({
            success: true,
            message: ACTION === "INCREASE"
                ? "Quantity increased successfully"
                : "Quantity decreased successfully",
            data: {
                CART_ID: data.CART_ID,
                PRODUCT_ID: data.PRODUCT_ID,
                QUANTITY: data.QUANTITY
            }
        });

    } catch (error) {

        console.error("Quantity Update Error:", error);

        return res.status(500).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
