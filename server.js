require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const s3Routes = require("./s3_upload");

const app = express();

// ==========================================
// CORS CONFIGURATION
// ==========================================

app.use(cors({
    origin: true,
    credentials: true,
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"]
}));

// ==========================================
// BODY PARSER
// ==========================================

app.use(express.json());

// ==========================================
// SERVE LOCAL UPLOADED IMAGES
// ==========================================

app.use(
    "/uploads",
    express.static(path.join(__dirname, "uploads"))
);

// ==========================================
// API ROUTE IMPORTS
// ==========================================

const sellerOnboarding = require("./seller_onboarding");
const customerregistration = require("./customer_registration");
const userLogin = require("./user_login");
const shippingprovider = require("./shipping_provider_management");
const offerdiscount = require("./offer_discount");
const products = require("./products");
const ordermanagement = require("./order_management");
const productvariant = require("./product_variant");
const state = require("./state");
const country = require("./country");
const businesstype = require("./business_type");
const sellerverification = require("./seller_verification");
const sellerdocs = require("./seller_docs");
const sellerbankdetails = require("./seller_bank_details");
const bankaccounttype = require("./bank_account_type");
const status = require("./status");
const categorymanagement = require("./category_management");
const category = require("./category");
const brandmanagement = require("./brand_management");
const taxrate = require("./tax_rate");
const subcategory = require("./sub_category");
const productcode = require("./product_code");
const documentverification = require("./document_verification");
const sellerapprovereject = require("./seller_approve_reject");
const colours = require("./colours");
const sizes = require("./sizes");
const materials = require("./materials");
const sellerdashboard = require("./seller_dashboard");
const datefilter = require("./date_filter");
const orderdashboard = require("./order_dashboard");
const allstatus = require("./all_status");
const paymentstatus = require("./payment_status");
const shippingstatus = require("./shipping_status");
const ordercount = require("./order_count");
const customeraddress = require("./customer_address");
const returnrequest = require("./return_request");
const returncount = require("./return_count");
const returnreason = require("./return_reason");
const allcategory = require("./all_category");
const shoppingcart = require("./shopping_cart");
const wishlist = require("./wishlist");
const movetocart = require("./move_to_cart");
const paymentmethod = require("./payment_method");
const placeorder = require("./place_order");
const sellerorders = require("./seller_orders");
const customerorders = require("./customer_orders");
const tracking = require("./tracking");
const shipping = require("./shipping");
const return_status = require("./return_status");
const return_dropdown = require("./return_dropdown");
const refund_method = require("./refund_method");
const refund = require("./refund");
const search = require("./search");
const admincat = require("./admincat");
const adminbrand = require("./adminbrand");
const adminsubcat = require("./adminsubcat");
const banner = require("./banner");
const charts = require("./charts");
const support = require("./support");
const logo = require("./logo");
const gstin = require("./gstin");
const deals = require("./deals");
const quantity = require("./quantity");

// ==========================================
// API ROUTE REGISTRATION
// ==========================================

app.use("/api/seller_onboarding", sellerOnboarding);
app.use("/api/customer_registration", customerregistration);
app.use("/api/user", userLogin);
app.use("/api/shipping_provider_management", shippingprovider);
app.use("/api/offer_discount", offerdiscount);
app.use("/api/products", products);
app.use("/api/order_management", ordermanagement);
app.use("/api/product_variant", productvariant);
app.use("/api/state", state);
app.use("/api/country", country);
app.use("/api/business_type", businesstype);
app.use("/api/seller_verification", sellerverification);
app.use("/api/seller_docs", sellerdocs);
app.use("/api/seller_bank_details", sellerbankdetails);
app.use("/api/bank_account_type", bankaccounttype);
app.use("/api/status", status);
app.use("/api/category_management", categorymanagement);
app.use("/api/category", category);
app.use("/api/brand_management", brandmanagement);
app.use("/api/tax_rate", taxrate);
app.use("/api/sub_category", subcategory);
app.use("/api/product_code", productcode);
app.use("/api/document_verification", documentverification);
app.use("/api/seller_approve_reject", sellerapprovereject);
app.use("/api/colours", colours);
app.use("/api/sizes", sizes);
app.use("/api/materials", materials);
app.use("/api/seller_dashboard", sellerdashboard);
app.use("/api/date_filter", datefilter);
app.use("/api/order_dashboard", orderdashboard);
app.use("/api/all_status", allstatus);
app.use("/api/payment_status", paymentstatus);
app.use("/api/shipping_status", shippingstatus);
app.use("/api/order_count", ordercount);
app.use("/api/customer_address", customeraddress);
app.use("/api/return_request", returnrequest);
app.use("/api/return_count", returncount);
app.use("/api/return_reason", returnreason);
app.use("/api/all_category", allcategory);
app.use("/api/shopping_cart", shoppingcart);
app.use("/api/wishlist", wishlist);
app.use("/api/move_to_cart", movetocart);
app.use("/api/payment_method", paymentmethod);
app.use("/api/place_order", placeorder);
app.use("/api/seller_orders", sellerorders);
app.use("/api/customer_orders", customerorders);
app.use("/api/s3", s3Routes);
app.use("/api/tracking", tracking);
app.use("/api/shipping", shipping);
app.use("/api/return_status", return_status);
app.use("/api/return_dropdown", return_dropdown);
app.use("/api/refund_method", refund_method);
app.use("/api/refund", refund);
app.use("/api/search", search);
app.use("/api/admincat", admincat);
app.use("/api/adminbrand", adminbrand);
app.use("/api/adminsubcat", adminsubcat);
app.use("/api/banner", banner);
app.use("/api/charts", charts);
app.use("/api/support", support);
app.use("/api/logo", logo);
app.use("/api/gstin", gstin);
app.use("/api/deals", deals);
app.use("/api/quantity", quantity);

// ==========================================
// TEST ROUTE
// ==========================================

app.get("/", (req, res) => {
    res.send("API server is running");
});

// ==========================================
// ERROR HANDLER
// ==========================================

app.use((err, req, res, next) => {
    console.error("API Error:", err.message);

    if (res.headersSent) {
        return next(err);
    }

    res.status(err.status || 500).json({
        STATUS: "ERROR",
        MESSAGE: err.message || "Internal server error"
    });
});

// ==========================================
// START SERVER
// ==========================================

const PORT = process.env.PORT || 81;

app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`API URL: http://localhost:${PORT}`);
    console.log(`Local uploads: ${path.join(__dirname, "uploads")}`);
});