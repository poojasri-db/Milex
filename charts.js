
const express = require("express");
const db = require("./db");
const authenticateToken = require("./auth_middleware");

const router = express.Router();

// GET: Complete Dashboard Details
router.get("/", authenticateToken, async (req, res) => {
    try {

        const { DATE_FILTER_ID } = req.query;

        // Validate DATE_FILTER_ID
        if (
            !DATE_FILTER_ID ||
            !Number.isInteger(Number(DATE_FILTER_ID)) ||
            Number(DATE_FILTER_ID) <= 0
        ) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Valid DATE_FILTER_ID is required"
            });
        }

        // Execute Stored Procedure
        const [result] = await db.query(
            "CALL sp_dashboard_get_details(?)",
            [Number(DATE_FILTER_ID)]
        );

        // Extract all six result sets
        const dashboardData = {

            SUMMARY: result[0]?.[0] || {},

            SALES_PERFORMANCE: result[1] || [],

            ORDERS_PERFORMANCE: result[2] || [],

            ORDER_STATUS: result[3] || [],

            RECENT_ORDERS: result[4] || [],

            TOP_SELLERS: result[5] || []

        };

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Dashboard details fetched successfully",
            DATA: dashboardData
        });

    } catch (error) {

        console.error("Dashboard API Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: error.sqlMessage || error.message
        });

    }
});

module.exports = router;
