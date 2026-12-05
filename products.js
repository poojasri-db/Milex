
const express = require("express");
const router = express.Router();
const db = require("./db");

// ==========================================
// INSERT PRODUCT
// POST /api/products/insert
// PUBLIC API
// ==========================================

router.post("/insert", async (req, res) => {
    try {
        const {
            PRODUCT_NAME,
            CATEGORY_ID,
            SUB_CATEGORY_ID,
            BRAND_ID,
            PRODUCT_IMAGE,
            PRODUCT_VIDEO,
            PRODUCT_DESCRIPTION,
            HSN_CODE,
            TAX_RATE,
            SELLING_PRICE,
            PRICE,
            DISCOUNT,
            STOCK_QUANTITY,
            MINIMUM_ORDER_QUANTITY,
            MAXIMUM_ORDER_QUANTITY,
            WEIGHT,
            LENGTH,
            WIDTH,
            HEIGHT,
            SELLER_ID,
            CREATED_BY
        } = req.body;

        const [result] = await db.query(
            "CALL sp_m_products_insert(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                PRODUCT_NAME,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID,
                PRODUCT_IMAGE,
                PRODUCT_VIDEO,
                PRODUCT_DESCRIPTION,
                HSN_CODE,
                TAX_RATE,
                SELLING_PRICE,
                PRICE,
                DISCOUNT,
                STOCK_QUANTITY,
                MINIMUM_ORDER_QUANTITY,
                MAXIMUM_ORDER_QUANTITY,
                WEIGHT,
                LENGTH,
                WIDTH,
                HEIGHT,
                SELLER_ID,
                CREATED_BY || null
            ]
        );

        res.status(200).json({
            status: true,
            message: "Product inserted successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("Product Insert Error:", error);

        res.status(500).json({
            status: false,
            message: error.sqlMessage || "Failed to insert product"
        });
    }
});


// ==========================================
// UPDATE PRODUCT
// PUT /api/products/update
// PUBLIC API
// ==========================================

router.put("/update", async (req, res) => {
    try {
        const {
            PRODUCT_ID,
            PRODUCT_NAME,
            CATEGORY_ID,
            SUB_CATEGORY_ID,
            BRAND_ID,
            PRODUCT_IMAGE,
            PRODUCT_VIDEO,
            PRODUCT_DESCRIPTION,
            HSN_CODE,
            TAX_RATE,
            SELLING_PRICE,
            PRICE,
            DISCOUNT,
            STOCK_QUANTITY,
            MINIMUM_ORDER_QUANTITY,
            MAXIMUM_ORDER_QUANTITY,
            WEIGHT,
            LENGTH,
            WIDTH,
            HEIGHT,
            SELLER_ID,
            UPDATED_BY
        } = req.body;

        const [result] = await db.query(
            "CALL sp_m_products_update(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [
                PRODUCT_ID,
                PRODUCT_NAME,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID,
                PRODUCT_IMAGE,
                PRODUCT_VIDEO,
                PRODUCT_DESCRIPTION,
                HSN_CODE,
                TAX_RATE,
                SELLING_PRICE,
                PRICE,
                DISCOUNT,
                STOCK_QUANTITY,
                MINIMUM_ORDER_QUANTITY,
                MAXIMUM_ORDER_QUANTITY,
                WEIGHT,
                LENGTH,
                WIDTH,
                HEIGHT,
                SELLER_ID,
                UPDATED_BY || null
            ]
        );

        res.status(200).json({
            status: true,
            message: "Product updated successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("Product Update Error:", error);

        res.status(500).json({
            status: false,
            message: error.sqlMessage || "Failed to update product"
        });
    }
});


// ==========================================
// GET PRODUCTS
// GET /api/products/get
// PUBLIC API
// ==========================================

router.get("/get", async (req, res) => {
    try {
        const {
            PRODUCT_ID = "-1",
            CATEGORY_ID = "-1",
            BRAND_ID = "-1",
            SELLER_ID = "-1",
            STATUS = "-1",
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        // Without token, default login type is CUSTOMER
        const loginType = "CUSTOMER";

        const [result] = await db.query(
            "CALL sp_m_products_get_new(?,?,?,?,?,?,?,?)",
            [
                PRODUCT_ID,
                CATEGORY_ID,
                BRAND_ID,
                SELLER_ID,
                STATUS,
                loginType,
                Number(LIMIT),
                Number(OFFSET)
            ]
        );

        const rows = result[0] || [];
        const productMap = new Map();

        for (const row of rows) {

            if (!productMap.has(row.PRODUCT_ID)) {

                const {
                    VARIANT_ID,
                    ...productDetails
                } = row;

                productMap.set(row.PRODUCT_ID, {
                    ...productDetails,
                    VARIANTS: []
                });
            }

            if (row.VARIANT_ID !== null) {

                const {
                    PRODUCT_ID,
                    PRODUCT_NAME,
                    PRODUCT_CODE_SKU,
                    CATEGORY_ID,
                    SUB_CATEGORY_ID,
                    BRAND_ID,
                    PRODUCT_IMAGE,
                    PRODUCT_VIDEO,
                    PRODUCT_DIMENSION,
                    PRODUCT_DESCRIPTION,
                    HSN_CODE,
                    TAX_RATE,
                    SELLER_ID,
                    IS_ACTIVE,
                    CREATED_BY,
                    UPDATED_BY,
                    CREATED_AT,
                    UPDATED_AT,
                    ...variantDetails
                } = row;

                productMap.get(row.PRODUCT_ID).VARIANTS.push(
                    variantDetails
                );
            }
        }

        return res.status(200).json({
            status: true,
            message: "Product details fetched successfully",
            data: Array.from(productMap.values())
        });

    } catch (error) {
        console.error("Product Get Error:", error);

        return res.status(500).json({
            status: false,
            message: error.sqlMessage || "Failed to fetch products"
        });
    }
});


// ==========================================
// DELETE PRODUCT (SOFT DELETE)
// DELETE /api/products/delete
// PUBLIC API
// ==========================================

router.delete("/delete", async (req, res) => {
    try {
        const {
            PRODUCT_ID,
            CATEGORY_ID,
            SUB_CATEGORY_ID,
            BRAND_ID
        } = req.body;

        const [result] = await db.query(
            "CALL sp_m_products_delete(?,?,?,?)",
            [
                PRODUCT_ID,
                CATEGORY_ID,
                SUB_CATEGORY_ID,
                BRAND_ID
            ]
        );

        res.status(200).json({
            status: true,
            message: "Product deactivated successfully",
            data: result[0] || []
        });

    } catch (error) {
        console.error("Product Delete Error:", error);

        res.status(500).json({
            status: false,
            message: error.sqlMessage || "Failed to deactivate product"
        });
    }
});

module.exports = router;
