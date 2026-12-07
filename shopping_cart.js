const express = require("express");
const router = express.Router();
const db = require("./db");
const authenticateToken = require("./auth_middleware");

// ==========================================
// HELPER: GET CUSTOMER_ID USING USER_ID
// ==========================================

async function getCustomerId(userId) {
    const [rows] = await db.query(
        `SELECT CUSTOMER_ID
         FROM m_customer_registration
         WHERE USER_ID = ?`,
        [userId]
    );

    return rows.length > 0 ? rows[0].CUSTOMER_ID : null;
}


// ==========================================
// INSERT SHOPPING CART
// ==========================================


// ==========================================
// INSERT SHOPPING CART
// ==========================================

router.post("/insert", authenticateToken, async (req, res) => {
    try {
        const userType = String(req.user.USER_TYPE || "")
            .trim()
            .toUpperCase();

        if (userType !== "CUSTOMER") {
            return res.status(403).json({
                success: false,
                message: "Access denied. Customer only."
            });
        }

        const {
            PRODUCT_ID,
            SELLER_ID = null,
            PRODUCT_VARIANT_ID = null,
            SIZE = null,
            QUANTITY,
            UNIT_PRICE,
            DISCOUNT,
            TAX,
            TOTAL_AMOUNT
        } = req.body || {};

        if (
            !Number.isInteger(Number(PRODUCT_ID)) || Number(PRODUCT_ID) <= 0 ||
            !Number.isInteger(Number(QUANTITY)) || Number(QUANTITY) <= 0 ||
            !Number.isFinite(Number(UNIT_PRICE)) || Number(UNIT_PRICE) < 0 ||
            !Number.isFinite(Number(DISCOUNT)) || Number(DISCOUNT) < 0 ||
            !Number.isFinite(Number(TAX)) || Number(TAX) < 0 ||
            !Number.isFinite(Number(TOTAL_AMOUNT)) || Number(TOTAL_AMOUNT) < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid or missing shopping cart details."
            });
        }

        // SELLER_ID OPTIONAL
        const sellerId =
            SELLER_ID !== null &&
            SELLER_ID !== undefined &&
            String(SELLER_ID).trim() !== ""
                ? Number(SELLER_ID)
                : null;

        if (
            sellerId !== null &&
            (!Number.isSafeInteger(sellerId) || sellerId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid SELLER_ID."
            });
        }

        // PRODUCT_VARIANT_ID OPTIONAL
        const variantId =
            PRODUCT_VARIANT_ID !== null &&
            PRODUCT_VARIANT_ID !== undefined &&
            String(PRODUCT_VARIANT_ID).trim() !== ""
                ? Number(PRODUCT_VARIANT_ID)
                : null;

        if (
            variantId !== null &&
            (!Number.isSafeInteger(variantId) || variantId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid PRODUCT_VARIANT_ID."
            });
        }

        // GET CUSTOMER_ID FROM LOGIN
        const CUSTOMER_ID = await getCustomerId(req.user.USER_ID);

        const [result] = await db.query(
            "CALL sp_o_shopping_cart_insert(?,?,?,?,?,?,?,?,?,?,?)",
            [
                Number(PRODUCT_ID),
                sellerId,
                variantId,
                SIZE && String(SIZE).trim() !== ""
                    ? String(SIZE).trim()
                    : null,
                Number(QUANTITY),
                Number(UNIT_PRICE),
                Number(DISCOUNT),
                Number(TAX),
                Number(TOTAL_AMOUNT),
                CUSTOMER_ID || null,
                req.user.USER_ID
            ]
        );

        return res.status(200).json({
            success: true,
            message: "Shopping cart item added successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("Shopping Cart Insert Error:", error);

        return res.status(500).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// UPDATE SHOPPING CART
// ==========================================

router.put("/update", authenticateToken, async (req, res) => {
    try {
        const userType = String(req.user.USER_TYPE || "")
            .trim()
            .toUpperCase();

        if (userType !== "CUSTOMER") {
            return res.status(403).json({
                success: false,
                message: "Access denied. Customer only."
            });
        }

        const {
            CART_ID,
            PRODUCT_ID,
            SELLER_ID = null,
            PRODUCT_VARIANT_ID = null,
            SIZE = null,
            QUANTITY,
            UNIT_PRICE,
            DISCOUNT,
            TAX,
            TOTAL_AMOUNT
        } = req.body || {};

        if (
            !Number.isInteger(Number(CART_ID)) || Number(CART_ID) <= 0 ||
            !Number.isInteger(Number(PRODUCT_ID)) || Number(PRODUCT_ID) <= 0 ||
            !Number.isInteger(Number(QUANTITY)) || Number(QUANTITY) <= 0 ||
            !Number.isFinite(Number(UNIT_PRICE)) || Number(UNIT_PRICE) < 0 ||
            !Number.isFinite(Number(DISCOUNT)) || Number(DISCOUNT) < 0 ||
            !Number.isFinite(Number(TAX)) || Number(TAX) < 0 ||
            !Number.isFinite(Number(TOTAL_AMOUNT)) || Number(TOTAL_AMOUNT) < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid or missing shopping cart details."
            });
        }

        // SELLER_ID OPTIONAL
        const sellerId =
            SELLER_ID !== null &&
            SELLER_ID !== undefined &&
            String(SELLER_ID).trim() !== ""
                ? Number(SELLER_ID)
                : null;

        if (
            sellerId !== null &&
            (!Number.isSafeInteger(sellerId) || sellerId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid SELLER_ID."
            });
        }

        // PRODUCT_VARIANT_ID OPTIONAL
        const variantId =
            PRODUCT_VARIANT_ID !== null &&
            PRODUCT_VARIANT_ID !== undefined &&
            String(PRODUCT_VARIANT_ID).trim() !== ""
                ? Number(PRODUCT_VARIANT_ID)
                : null;

        if (
            variantId !== null &&
            (!Number.isSafeInteger(variantId) || variantId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid PRODUCT_VARIANT_ID."
            });
        }

        // GET CUSTOMER_ID FROM LOGIN
        const CUSTOMER_ID = await getCustomerId(req.user.USER_ID);

        const [result] = await db.query(
            "CALL sp_o_shopping_cart_update(?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                Number(CART_ID),
                Number(PRODUCT_ID),
                sellerId,
                variantId,
                SIZE && String(SIZE).trim() !== ""
                    ? String(SIZE).trim()
                    : null,
                CUSTOMER_ID || null,
                Number(QUANTITY),
                Number(UNIT_PRICE),
                Number(DISCOUNT),
                Number(TAX),
                Number(TOTAL_AMOUNT),
                req.user.USER_ID
            ]
        );

        return res.status(200).json({
            success: true,
            message: "Shopping cart updated successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("Shopping Cart Update Error:", error);

        return res.status(500).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});


// ==========================================
// GET SHOPPING CART
// ==========================================

router.get("/get", async (req, res) => {
    try {

        const {
            CART_ID = -1,
            PRODUCT_ID = -1,
            SELLER_ID = -1,
            PRODUCT_VARIANT_ID = -1,
            SIZE = "-1",
            CUSTOMER_ID,
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        // CUSTOMER ID VALIDATION
        if (
            CUSTOMER_ID === undefined ||
            CUSTOMER_ID === "" ||
            !Number.isInteger(Number(CUSTOMER_ID)) ||
            Number(CUSTOMER_ID) <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid CUSTOMER_ID is required"
            });
        }

        // CALL STORED PROCEDURE
        const [result] = await db.query(
            "CALL sp_o_shopping_cart_get(?,?,?,?,?,?,?,?)",
            [
                Number(CART_ID),
                Number(PRODUCT_ID),
                Number(SELLER_ID),
                Number(PRODUCT_VARIANT_ID),
                SIZE,
                Number(CUSTOMER_ID),
                Number(LIMIT),
                Number(OFFSET)
            ]
        );

        // FETCH CART DETAILS
        const cartData = result[0] || [];

        return res.status(200).json({
            success: true,
            message: cartData.length > 0
                ? "Shopping cart details fetched successfully"
                : "No shopping cart records found for this customer",
            CUSTOMER_ID: Number(CUSTOMER_ID),
            total_records: cartData.length,
            data: cartData
        });

    } catch (error) {

        console.error("Shopping Cart Get Error:", error);

        return res.status(500).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});

// ==========================================
// DELETE SHOPPING CART
// ==========================================

router.delete("/delete", authenticateToken, async (req, res) => {
    try {
        const userType = String(req.user.USER_TYPE || "")
            .trim()
            .toUpperCase();

        if (userType !== "CUSTOMER") {
            return res.status(403).json({
                success: false,
                message: "Access denied. Customer only."
            });
        }

        const {
            CART_ID,
            PRODUCT_ID,
            SELLER_ID = null,
            PRODUCT_VARIANT_ID = null
        } = req.body || {};

        if (
            !Number.isInteger(Number(CART_ID)) || Number(CART_ID) <= 0 ||
            !Number.isInteger(Number(PRODUCT_ID)) || Number(PRODUCT_ID) <= 0
        ) {
            return res.status(400).json({
                success: false,
                message: "Valid CART_ID and PRODUCT_ID are required."
            });
        }

        // SELLER_ID OPTIONAL
        const sellerId =
            SELLER_ID !== null &&
            SELLER_ID !== undefined &&
            String(SELLER_ID).trim() !== ""
                ? Number(SELLER_ID)
                : null;

        if (
            sellerId !== null &&
            (!Number.isSafeInteger(sellerId) || sellerId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid SELLER_ID."
            });
        }

        // PRODUCT_VARIANT_ID OPTIONAL
        const variantId =
            PRODUCT_VARIANT_ID !== null &&
            PRODUCT_VARIANT_ID !== undefined &&
            String(PRODUCT_VARIANT_ID).trim() !== ""
                ? Number(PRODUCT_VARIANT_ID)
                : null;

        if (
            variantId !== null &&
            (!Number.isSafeInteger(variantId) || variantId <= 0)
        ) {
            return res.status(400).json({
                success: false,
                message: "Invalid PRODUCT_VARIANT_ID."
            });
        }

        // GET CUSTOMER_ID FROM LOGIN
        const CUSTOMER_ID = await getCustomerId(req.user.USER_ID);

        const [result] = await db.query(
            "CALL sp_o_shopping_cart_delete(?,?,?,?,?)",
            [
                Number(CART_ID),
                Number(PRODUCT_ID),
                sellerId,
                variantId,
                CUSTOMER_ID || null
            ]
        );

        return res.status(200).json({
            success: true,
            message: "Shopping cart item deleted successfully",
            data: result[0]
        });

    } catch (error) {
        console.error("Shopping Cart Delete Error:", error);

        return res.status(500).json({
            success: false,
            message: error.sqlMessage || error.message
        });
    }
});


module.exports = router;