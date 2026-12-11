
const express = require("express");
const router = express.Router();

const db = require("./db");

// ==========================================
// GET ACTIVE DEALS & OFFERS
// GET /api/deals-offers/get
// PUBLIC API - NO TOKEN
// ==========================================

router.get("/get", async (req, res) => {
    try {

        const {
            LIMIT = 10,
            OFFSET = 0
        } = req.query;

        // Validate pagination
        if (
            !Number.isInteger(Number(LIMIT)) ||
            !Number.isInteger(Number(OFFSET)) ||
            Number(LIMIT) < 0 ||
            Number(OFFSET) < 0
        ) {
            return res.status(400).json({
                success: false,
                message: "INVALID LIMIT OR OFFSET"
            });
        }

        const [results] = await db.query(
            "CALL sp_get_active_deals_offers(?, ?)",
            [
                Number(LIMIT),
                Number(OFFSET)
            ]
        );

        const activeOffers = results[0] || [];

        const highestPriorityOffer = results[1]?.[0] || null;

        return res.status(200).json({
            success: true,
            message: "DEALS AND OFFERS FETCHED SUCCESSFULLY",
            data: {
                active_offers: activeOffers,
                highest_priority_offer: highestPriorityOffer
            }
        });

    } catch (error) {

        console.error("GET DEALS & OFFERS ERROR:", error);

        return res.status(500).json({
            success: false,
            message: "INTERNAL SERVER ERROR",
            error: error.message
        });
    }
});

module.exports = router;
