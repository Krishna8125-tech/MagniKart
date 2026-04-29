const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const Product = require('../models/product');
const Order = require('../models/order');
const Log = require('../models/log');
const User = require('../models/user');
const { publish, subscribe } = require('../lib/realtime');

// Middleware to check if user is admin
router.use((req, res, next) => {
    if (!req.session.user || req.session.user.role !== 'admin') {
        return res.redirect('/login');
    }
    next();
});

function getStartOfToday() {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function formatDateKeyUtc(date) {
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function buildRecentDateRange(days) {
    const today = getStartOfToday();
    const keys = [];
    for (let i = days - 1; i >= 0; i -= 1) {
        const day = new Date(today);
        day.setUTCDate(today.getUTCDate() - i);
        keys.push(formatDateKeyUtc(day));
    }
    return keys;
}

function sanitizeStatus(status) {
    const allowed = ['placed', 'processing', 'shipped', 'delivered', 'cancelled'];
    return allowed.includes(status) ? status : null;
}

function parsePositiveInteger(value, fallback) {
    const num = Number.parseInt(value, 10);
    if (!Number.isFinite(num) || num <= 0) return fallback;
    return num;
}

function normalizeUser(user) {
    return {
        _id: user._id,
        fullName: String(user.fullName || '').trim(),
        username: String(user.username || '').trim(),
        email: String(user.email || '').trim(),
        phone: String(user.phone || '').trim(),
        role: String(user.role || 'customer').trim(),
        city: String(user.address?.city || '').trim(),
        state: String(user.address?.state || '').trim(),
        country: String(user.address?.country || '').trim()
    };
}

function buildDataSourceInfo() {
    const host = String(mongoose.connection?.host || '');
    const dbName = String(mongoose.connection?.name || '');
    const isLocal = host === '127.0.0.1' || host === 'localhost' || host === '::1';

    return {
        host: host || 'unknown',
        dbName: dbName || 'unknown',
        mode: isLocal ? 'local' : 'shared'
    };
}

function writeSse(res, eventName, payload) {
    const safeEvent = String(eventName || 'message');
    const data = JSON.stringify(payload || {});
    res.write(`event: ${safeEvent}\n`);
    res.write(`data: ${data}\n\n`);
}

async function buildDashboardData() {
    const trendWindowDays = 7;
    const startOfToday = getStartOfToday();
    const trendDateKeys = buildRecentDateRange(trendWindowDays);
    const trendStartDate = new Date(startOfToday);
    trendStartDate.setUTCDate(startOfToday.getUTCDate() - (trendWindowDays - 1));

    const [
        productCount,
        lowStockCount,
        totalOrders,
        activeOrders,
        pendingPayments,
        todayRevenueResult,
        totalRevenueResult,
        recentOrders,
        lowStockProducts,
        recentLogs,
        userCount,
        userDetails,
        trendRows,
        statusRows
    ] = await Promise.all([
        Product.countDocuments(),
        Product.countDocuments({ stock: { $lte: 5 } }),
        Order.countDocuments(),
        Order.countDocuments({ status: { $in: ['placed', 'processing', 'shipped'] } }),
        Order.countDocuments({ paymentStatus: 'pending' }),
        Order.aggregate([
            { $match: { createdAt: { $gte: startOfToday }, status: { $ne: 'cancelled' } } },
            { $group: { _id: null, total: { $sum: '$totalAmount' } } }
        ]),
        Order.aggregate([
            { $match: { status: { $ne: 'cancelled' } } },
            { $group: { _id: null, total: { $sum: '$totalAmount' } } }
        ]),
        Order.find()
            .sort({ createdAt: -1 })
            .limit(8)
            .select('orderNumber totalAmount status paymentStatus createdAt shippingAddress.fullName')
            .lean(),
        Product.find({ stock: { $lte: 8 } })
            .sort({ stock: 1, name: 1 })
            .limit(10)
            .select('name category stock')
            .lean(),
        Log.find()
            .sort({ timestamp: -1 })
            .limit(12)
            .populate('productId', 'name')
            .populate('userId', 'username email')
            .select('action timestamp userId productId')
            .lean(),
        User.countDocuments(),
        User.find()
            .sort({ username: 1 })
            .limit(100)
            .select('username fullName email phone role address.city address.state address.country')
            .lean(),
        Order.aggregate([
            { $match: { createdAt: { $gte: trendStartDate } } },
            {
                $group: {
                    _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: 'UTC' } },
                    orders: { $sum: 1 },
                    revenue: {
                        $sum: {
                            $cond: [{ $ne: ['$status', 'cancelled'] }, '$totalAmount', 0]
                        }
                    }
                }
            },
            { $sort: { _id: 1 } }
        ]),
        Order.aggregate([
            { $group: { _id: '$status', count: { $sum: 1 } } }
        ])
    ]);

    const todayRevenue = Number(todayRevenueResult[0]?.total || 0);
    const totalRevenue = Number(totalRevenueResult[0]?.total || 0);
    const trendByDate = {};
    for (const row of trendRows || []) {
        trendByDate[row._id] = {
            orders: Number(row.orders || 0),
            revenue: Number(row.revenue || 0)
        };
    }

    const trendLabels = trendDateKeys.map((key) => {
        const [year, month, day] = key.split('-').map(Number);
        return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString('en-IN', {
            day: '2-digit',
            month: 'short',
            timeZone: 'UTC'
        });
    });
    const ordersPerDay = trendDateKeys.map((key) => Number(trendByDate[key]?.orders || 0));
    const revenuePerDay = trendDateKeys.map((key) => Number(trendByDate[key]?.revenue || 0));

    const statusOrder = ['placed', 'processing', 'shipped', 'delivered', 'cancelled'];
    const statusMap = statusOrder.reduce((acc, status) => {
        acc[status] = 0;
        return acc;
    }, {});

    for (const row of statusRows || []) {
        const status = String(row._id || '').trim();
        if (Object.prototype.hasOwnProperty.call(statusMap, status)) {
            statusMap[status] = Number(row.count || 0);
        }
    }

    const statusBreakdown = statusOrder.map((status) => ({
        status,
        count: statusMap[status]
    }));
    const normalizedUsers = (userDetails || []).map(normalizeUser);

    return {
        stats: {
            totalUsers: userCount,
            totalProducts: productCount,
            lowStockItems: lowStockCount,
            totalOrders,
            activeOrders,
            pendingPayments,
            todayRevenue,
            totalRevenue
        },
        userDetails: normalizedUsers,
        recentOrders,
        lowStockProducts,
        recentLogs,
        analytics: {
            trendLabels,
            ordersPerDay,
            revenuePerDay,
            statusBreakdown
        },
        dataSource: buildDataSourceInfo(),
        generatedAt: new Date()
    };
}

router.get('/dashboard', async (req, res) => {
    try {
        const data = await buildDashboardData();
        res.render('admin-dashboard', {
            ...data,
            message: req.query.message || '',
            error: req.query.error || ''
        });
    } catch (err) {
        console.error('Admin dashboard error:', err);
        res.status(500).send('Admin dashboard failed to load.');
    }
});

router.get('/dashboard/live', async (req, res) => {
    try {
        const data = await buildDashboardData();
        return res.json(data);
    } catch (err) {
        console.error('Admin live data error:', err);
        return res.status(500).json({ error: 'Could not load live admin data.' });
    }
});

router.get('/dashboard/stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') {
        res.flushHeaders();
    }

    let closed = false;
    let inFlight = false;
    let pending = false;

    const pushSnapshot = async () => {
        if (closed) return;
        if (inFlight) {
            pending = true;
            return;
        }

        inFlight = true;
        do {
            pending = false;
            try {
                const data = await buildDashboardData();
                if (!closed) {
                    writeSse(res, 'dashboard', data);
                }
            } catch (err) {
                console.error('Admin stream snapshot error:', err);
                if (!closed) {
                    writeSse(res, 'error', { error: 'Could not load dashboard snapshot.' });
                }
            }
        } while (pending && !closed);
        inFlight = false;
    };

    writeSse(res, 'connected', { ok: true, at: new Date().toISOString() });
    await pushSnapshot();

    const unsubscribe = subscribe(() => {
        pushSnapshot();
    });
    const heartbeat = setInterval(() => {
        if (!closed) writeSse(res, 'ping', { at: new Date().toISOString() });
    }, 25000);

    req.on('close', () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
    });
});

router.get('/users/:id/activity', async (req, res) => {
    try {
        const userId = String(req.params.id || '').trim();
        if (!/^[a-fA-F0-9]{24}$/.test(userId)) {
            return res.status(400).json({ error: 'Invalid user id.' });
        }
        const objectUserId = new mongoose.Types.ObjectId(userId);

        const [user, recentLogs, recentOrders, orderCounts, spendAggregate] = await Promise.all([
            User.findById(userId)
                .select('username fullName email phone role address.city address.state address.country')
                .lean(),
            Log.find({ userId })
                .sort({ timestamp: -1 })
                .limit(20)
                .populate('productId', 'name')
                .select('action timestamp productId')
                .lean(),
            Order.find({ user: userId })
                .sort({ createdAt: -1 })
                .limit(10)
                .select('orderNumber status paymentStatus totalAmount createdAt')
                .lean(),
            Order.aggregate([
                { $match: { user: objectUserId } },
                {
                    $group: {
                        _id: null,
                        totalOrders: { $sum: 1 },
                        activeOrders: {
                            $sum: {
                                $cond: [{ $in: ['$status', ['placed', 'processing', 'shipped']] }, 1, 0]
                            }
                        },
                        cancelledOrders: {
                            $sum: {
                                $cond: [{ $eq: ['$status', 'cancelled'] }, 1, 0]
                            }
                        },
                        deliveredOrders: {
                            $sum: {
                                $cond: [{ $eq: ['$status', 'delivered'] }, 1, 0]
                            }
                        }
                    }
                }
            ]),
            Order.aggregate([
                { $match: { user: objectUserId, status: { $ne: 'cancelled' } } },
                { $group: { _id: null, totalSpent: { $sum: '$totalAmount' } } }
            ])
        ]);

        if (!user) {
            return res.status(404).json({ error: 'User not found.' });
        }

        return res.json({
            user: normalizeUser(user),
            summary: {
                totalOrders: Number(orderCounts[0]?.totalOrders || 0),
                activeOrders: Number(orderCounts[0]?.activeOrders || 0),
                deliveredOrders: Number(orderCounts[0]?.deliveredOrders || 0),
                cancelledOrders: Number(orderCounts[0]?.cancelledOrders || 0),
                totalSpent: Number(spendAggregate[0]?.totalSpent || 0),
                lastOrderAt: recentOrders[0]?.createdAt || null
            },
            recentLogs: (recentLogs || []).map((item) => ({
                action: String(item.action || 'event'),
                timestamp: item.timestamp,
                productName: item.productId?.name ? String(item.productId.name) : ''
            })),
            recentOrders: (recentOrders || []).map((item) => ({
                _id: item._id,
                orderNumber: item.orderNumber,
                status: item.status,
                paymentStatus: item.paymentStatus,
                totalAmount: Number(item.totalAmount || 0),
                createdAt: item.createdAt
            }))
        });
    } catch (err) {
        console.error('User activity fetch error:', err);
        return res.status(500).json({ error: 'Could not load user activity.' });
    }
});

router.post('/add-product', async (req, res) => {
    try {
        const payload = {
            name: String(req.body.name || '').trim(),
            description: String(req.body.description || '').trim(),
            image: String(req.body.image || '').trim(),
            category: String(req.body.category || '').trim(),
            price: Number(req.body.price || 0),
            stock: Number.parseInt(req.body.stock, 10) || 0
        };
        const newProduct = new Product(payload);
        await newProduct.save();
        publish('products:changed', { productId: String(newProduct._id), action: 'add_product' });
        res.redirect('/admin/dashboard?message=Product+published+successfully');
    } catch (err) {
        console.error('Add product error:', err);
        res.redirect('/admin/dashboard?error=Error+adding+product');
    }
});

router.post('/orders/:id/status', async (req, res) => {
    try {
        const nextStatus = sanitizeStatus(String(req.body.status || '').trim());
        if (!nextStatus) {
            return res.redirect('/admin/dashboard?error=Invalid+order+status');
        }

        const order = await Order.findById(req.params.id);
        if (!order) {
            return res.redirect('/admin/dashboard?error=Order+not+found');
        }

        order.status = nextStatus;
        if (nextStatus === 'cancelled' && !order.cancelledAt) {
            order.cancelledAt = new Date();
        }
        await order.save();
        publish('orders:changed', { orderId: String(order._id), action: 'status_update', status: nextStatus });

        return res.redirect('/admin/dashboard?message=Order+status+updated');
    } catch (err) {
        console.error('Order status update error:', err);
        return res.redirect('/admin/dashboard?error=Could+not+update+order+status');
    }
});

router.post('/products/:id/restock', async (req, res) => {
    try {
        const qty = parsePositiveInteger(req.body.quantity, null);
        if (!qty) {
            return res.redirect('/admin/dashboard?error=Invalid+restock+quantity');
        }

        const result = await Product.updateOne({ _id: req.params.id }, { $inc: { stock: qty } });
        if (result.modifiedCount !== 1) {
            return res.redirect('/admin/dashboard?error=Product+not+found');
        }
        publish('products:changed', { productId: String(req.params.id), action: 'restock', quantity: qty });

        return res.redirect('/admin/dashboard?message=Stock+updated');
    } catch (err) {
        console.error('Restock error:', err);
        return res.redirect('/admin/dashboard?error=Could+not+restock+product');
    }
});

module.exports = router;
