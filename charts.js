
const express = require("express");
const db = require("./db");
const authenticateToken = require("./auth_middleware");

const router = express.Router();

// Helper function to execute stored procedures
async function executeProcedure(procedure, params) {
    const placeholders = params.map(() => "?").join(", ");

    const [result] = await db.query(
        `CALL ${procedure}(${placeholders})`,
        params
    );

    return result[0] || [];
}

// GET: Complete Dashboard Charts API
router.get("/", authenticateToken, async (req, res) => {
    try {
        const { DATE_FILTER_ID, LIMIT = 10, OFFSET = 0 } = req.query;

        // Validation
        if (!DATE_FILTER_ID || !Number.isInteger(Number(DATE_FILTER_ID)) ||
            Number(DATE_FILTER_ID) <= 0) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Valid DATE_FILTER_ID is required"
            });
        }

        const filterId = Number(DATE_FILTER_ID);
        const limit = Number(LIMIT);
        const offset = Number(OFFSET);

        if (!Number.isInteger(limit) || limit <= 0 ||
            !Number.isInteger(offset) || offset < 0) {
            return res.status(400).json({
                STATUS: "FAILURE",
                MESSAGE: "Invalid LIMIT or OFFSET"
            });
        }

        // Execute all dashboard stored procedures
        const [
            summary,
            salesPerformance,
            ordersChart,
            orderStatus,
            recentOrders,
            topSellers
        ] = await Promise.all([

            executeProcedure(
                "sp_dashboard_summary",
                [filterId]
            ),

            executeProcedure(
                "sp_dashboard_sales_performance",
                [filterId]
            ),

            executeProcedure(
                "sp_dashboard_orders_chart",
                [filterId]
            ),

            executeProcedure(
                "sp_dashboard_order_status",
                [filterId]
            ),

            executeProcedure(
                "sp_dashboard_recent_orders",
                [filterId, limit, offset]
            ),

            executeProcedure(
                "sp_dashboard_top_sellers",
                [filterId, limit, offset]
            )

        ]);

        return res.status(200).json({
            STATUS: "SUCCESS",
            MESSAGE: "Dashboard data fetched successfully",

            DATA: {
                SUMMARY: summary[0] || {},

                SALES_PERFORMANCE: salesPerformance,

                ORDERS_CHART: ordersChart,

                ORDER_STATUS: orderStatus,

                RECENT_ORDERS: recentOrders,

                TOP_SELLERS: topSellers
            }
        });

    } catch (error) {

        console.error("Dashboard API Error:", error);

        return res.status(500).json({
            STATUS: "FAILURE",
            MESSAGE: "Failed to fetch dashboard data",
            ERROR: error.sqlMessage || error.message
        });
    }
});

module.exports = router;
