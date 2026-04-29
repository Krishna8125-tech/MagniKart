const express = require('express');
const router = express.Router();
const Product = require('../models/product');
const User = require('../models/user');
const Order = require('../models/order');
const Log = require('../models/log');
const { publish } = require('../lib/realtime');

router.use((req, res, next) => {
    if (!req.session.user) return res.redirect('/login');
    next();
});

function buildCartMeta(cartItems) {
    const items = Array.isArray(cartItems) ? cartItems : [];
    const cartCount = items.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
    const cartQtyByProduct = items.reduce((acc, item) => {
        if (!item || !item.product) return acc;
        acc[item.product.toString()] = Number(item.quantity || 0);
        return acc;
    }, {});
    return { cartCount, cartQtyByProduct };
}

function normalizeCategories(categories) {
    return (categories || [])
        .map(c => (typeof c === 'string' ? c : String(c || '')).trim())
        .filter(c => c.length > 0)
        .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

function generateOrderNumber() {
    const ts = Date.now().toString().slice(-8);
    const rnd = Math.floor(1000 + Math.random() * 9000);
    return `MGN-${ts}-${rnd}`;
}

router.get('/profile', async (req, res) => {
    try {
        const [user, orderCount] = await Promise.all([
            User.findById(req.session.user._id).select('username email fullName phone address cart wishlist'),
            Order.countDocuments({ user: req.session.user._id })
        ]);
        if (!user) return res.status(404).send('User not found.');

        const { cartCount } = buildCartMeta(user.cart || []);
        const wishlistCount = (user.wishlist || []).length;

        res.render('profile', {
            profile: user,
            cartCount,
            wishlistCount,
            orderCount,
            updated: req.query.updated === '1'
        });
    } catch (err) {
        console.error('Profile page error:', err);
        return res.status(500).send('Could not load profile.');
    }
});

router.post('/profile/update', async (req, res) => {
    try {
        const {
            username,
            email,
            fullName,
            phone,
            line1,
            line2,
            city,
            state,
            pincode,
            country
        } = req.body;

        const trimmedUsername = (username || '').trim();
        const trimmedEmail = (email || '').trim();
        if (!trimmedUsername || !trimmedEmail) {
            return res.status(400).send('Username and email are required.');
        }

        const existingUser = await User.findOne({
            email: trimmedEmail,
            _id: { $ne: req.session.user._id }
        }).select('_id');
        if (existingUser) {
            return res.status(409).send('Email is already in use by another account.');
        }

        const user = await User.findById(req.session.user._id);
        if (!user) return res.status(404).send('User not found.');

        user.username = trimmedUsername;
        user.email = trimmedEmail;
        user.fullName = (fullName || '').trim();
        user.phone = (phone || '').trim();
        user.address = {
            line1: (line1 || '').trim(),
            line2: (line2 || '').trim(),
            city: (city || '').trim(),
            state: (state || '').trim(),
            pincode: (pincode || '').trim(),
            country: (country || 'India').trim()
        };
        await user.save();

        req.session.user = {
            _id: user._id,
            fullName: user.fullName,
            username: user.username,
            email: user.email,
            role: user.role
        };
        publish('user:updated', { userId: String(user._id) });

        return res.redirect('/shop/profile?updated=1');
    } catch (err) {
        console.error('Profile update error:', err);
        return res.status(500).send('Could not update profile.');
    }
});

router.get('/', async (req, res) => {
    try {
        let query = {};
        if (req.query.search) query.name = { $regex: req.query.search, $options: 'i' };
        if (req.query.category) query.category = req.query.category;

        let findAction = Product.find(query);
        if (req.query.sort === 'priceAsc') findAction = findAction.sort({ price: 1 });
        else if (req.query.sort === 'priceDesc') findAction = findAction.sort({ price: -1 });

        const [products, categories, user, orderCount] = await Promise.all([
            findAction,
            Product.distinct('category'),
            User.findById(req.session.user._id).select('wishlist cart'),
            Order.countDocuments({ user: req.session.user._id })
        ]);

        const wishlistIds = (user?.wishlist || []).map(id => id.toString());
        const { cartCount, cartQtyByProduct } = buildCartMeta(user?.cart || []);

        res.render('index', {
            prods: products,
            search: req.query.search || '',
            sort: req.query.sort || '',
            category: req.query.category || '',
            categories: normalizeCategories(categories),
            wishlistIds,
            cartCount,
            cartQtyByProduct,
            orderCount
        });
    } catch (err) {
        console.error('Shop page error:', err);
        res.status(500).send('Storefront failed to load. Please retry.');
    }
});

router.post('/add-to-wishlist', async (req, res) => {
    try {
        const productId = req.body.productId;
        const product = await Product.findById(productId).select('_id');
        if (!product) return res.status(404).send('Product not found.');

        const user = await User.findById(req.session.user._id).select('wishlist');
        if (!user) return res.status(404).send('User not found.');

        user.wishlist = user.wishlist || [];
        const alreadyAdded = user.wishlist.some(id => id.toString() === productId);
        if (!alreadyAdded) {
            user.wishlist.push(product._id);
            await user.save();
        }

        await new Log({
            userId: req.session.user._id,
            productId: product._id,
            action: 'wishlist_add'
        }).save();
        publish('activity:changed', {
            userId: String(req.session.user._id),
            productId: String(product._id),
            action: 'wishlist_add'
        });

        const redirectTarget = req.get('referer') || '/shop';
        return res.redirect(redirectTarget);
    } catch (err) {
        console.error('Add to wishlist error:', err);
        return res.status(500).send('Could not add item to wishlist.');
    }
});

router.get('/wishlist', async (req, res) => {
    try {
        const [user, orderCount] = await Promise.all([
            User.findById(req.session.user._id).populate('wishlist').select('wishlist cart'),
            Order.countDocuments({ user: req.session.user._id })
        ]);
        if (!user) return res.status(404).send('User not found.');

        const { cartCount } = buildCartMeta(user.cart || []);
        res.render('wishlist', { items: user.wishlist || [], cartCount, orderCount });
    } catch (err) {
        console.error('Wishlist page error:', err);
        res.status(500).send('Could not load wishlist.');
    }
});

router.post('/wishlist/remove', async (req, res) => {
    try {
        const productId = req.body.productId;
        const user = await User.findById(req.session.user._id).select('wishlist');
        if (!user) return res.status(404).send('User not found.');

        user.wishlist = (user.wishlist || []).filter(id => id.toString() !== productId);
        await user.save();

        const redirectTarget = req.get('referer') || '/shop/wishlist';
        return res.redirect(redirectTarget);
    } catch (err) {
        console.error('Wishlist remove error:', err);
        return res.status(500).send('Could not remove item from wishlist.');
    }
});

router.post('/add-to-cart', async (req, res) => {
    try {
        const productId = req.body.productId;
        const product = await Product.findById(productId).select('_id stock');
        if (!product) return res.status(404).send('Product not found.');
        if (Number(product.stock || 0) < 1) return res.status(400).send('Product is out of stock.');

        const user = await User.findById(req.session.user._id).select('cart');
        if (!user) return res.status(404).send('User not found.');

        user.cart = user.cart || [];
        const existingItem = user.cart.find(item => item.product.toString() === productId);
        if (existingItem) {
            existingItem.quantity = Math.min(
                Number(existingItem.quantity || 0) + 1,
                Number(product.stock || 0)
            );
        } else {
            user.cart.push({ product: product._id, quantity: 1 });
        }
        await user.save();

        await new Log({
            userId: req.session.user._id,
            productId: product._id,
            action: 'cart_add'
        }).save();
        publish('activity:changed', {
            userId: String(req.session.user._id),
            productId: String(product._id),
            action: 'cart_add'
        });

        const redirectTarget = req.get('referer') || '/shop';
        return res.redirect(redirectTarget);
    } catch (err) {
        console.error('Add to cart error:', err);
        return res.status(500).send('Could not add item to cart.');
    }
});

router.get('/cart', async (req, res) => {
    try {
        const [user, orderCount] = await Promise.all([
            User.findById(req.session.user._id).populate('cart.product').select('cart wishlist username fullName phone address'),
            Order.countDocuments({ user: req.session.user._id })
        ]);
        if (!user) return res.status(404).send('User not found.');

        const cartItems = (user.cart || [])
            .filter(item => item.product)
            .map(item => {
                const quantity = Number(item.quantity || 1);
                const price = Number(item.product.price || 0);
                return {
                    product: item.product,
                    quantity,
                    lineTotal: quantity * price
                };
            });

        const subtotal = cartItems.reduce((sum, item) => sum + item.lineTotal, 0);
        const totalItems = cartItems.reduce((sum, item) => sum + item.quantity, 0);
        const wishlistCount = (user.wishlist || []).length;

        res.render('cart', {
            items: cartItems,
            subtotal,
            totalItems,
            wishlistCount,
            orderCount,
            checkoutName: user.fullName || user.username || '',
            checkoutPhone: user.phone || '',
            checkoutLine1: user.address?.line1 || '',
            checkoutLine2: user.address?.line2 || '',
            checkoutCity: user.address?.city || '',
            checkoutState: user.address?.state || '',
            checkoutPincode: user.address?.pincode || '',
            checkoutCountry: user.address?.country || 'India'
        });
    } catch (err) {
        console.error('Cart page error:', err);
        return res.status(500).send('Could not load cart.');
    }
});

router.post('/cart/update', async (req, res) => {
    try {
        const productId = req.body.productId;
        const requestedQty = parseInt(req.body.quantity, 10);
        const user = await User.findById(req.session.user._id).select('cart');
        if (!user) return res.status(404).send('User not found.');

        user.cart = user.cart || [];
        const item = user.cart.find(entry => entry.product.toString() === productId);
        if (!item) return res.redirect('/shop/cart');

        if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
            user.cart = user.cart.filter(entry => entry.product.toString() !== productId);
        } else {
            const product = await Product.findById(productId).select('stock');
            const maxStock = Number(product?.stock || 0);
            if (maxStock <= 0) {
                user.cart = user.cart.filter(entry => entry.product.toString() !== productId);
            } else {
                item.quantity = Math.min(requestedQty, maxStock);
            }
        }

        await user.save();
        return res.redirect('/shop/cart');
    } catch (err) {
        console.error('Cart update error:', err);
        return res.status(500).send('Could not update cart.');
    }
});

router.post('/cart/remove', async (req, res) => {
    try {
        const productId = req.body.productId;
        const user = await User.findById(req.session.user._id).select('cart');
        if (!user) return res.status(404).send('User not found.');

        user.cart = (user.cart || []).filter(item => item.product.toString() !== productId);
        await user.save();
        return res.redirect('/shop/cart');
    } catch (err) {
        console.error('Cart remove error:', err);
        return res.status(500).send('Could not remove item from cart.');
    }
});

router.post('/orders/place', async (req, res) => {
    try {
        const {
            fullName,
            phone,
            line1,
            line2,
            city,
            state,
            pincode,
            country,
            paymentMethod
        } = req.body;

        if (!fullName || !phone || !line1 || !city || !state || !pincode) {
            return res.status(400).send('Please fill all required address fields.');
        }
        if (!['COD', 'UPI', 'CARD'].includes(paymentMethod)) {
            return res.status(400).send('Invalid payment method.');
        }

        const user = await User.findById(req.session.user._id).populate('cart.product').select('cart');
        if (!user) return res.status(404).send('User not found.');

        const cartItems = (user.cart || []).filter(item => item.product);
        if (!cartItems.length) return res.status(400).send('Your cart is empty.');

        const orderItems = [];
        let subtotal = 0;

        for (const item of cartItems) {
            const productId = item.product._id;
            const product = await Product.findById(productId).select('name image price stock');
            const quantity = Number(item.quantity || 0);

            if (!product || quantity < 1) continue;
            if (Number(product.stock || 0) < quantity) {
                return res
                    .status(409)
                    .send(`Insufficient stock for "${product.name}". Please update cart quantity.`);
            }

            const unitPrice = Number(product.price || 0);
            const lineTotal = unitPrice * quantity;

            orderItems.push({
                product: product._id,
                name: product.name,
                image: product.image || '',
                unitPrice,
                quantity,
                lineTotal
            });
            subtotal += lineTotal;
        }

        if (!orderItems.length) return res.status(400).send('Your cart has no valid items.');

        const shippingFee = subtotal >= 1000 ? 0 : 49;
        const totalAmount = subtotal + shippingFee;

        const deductedItems = [];
        for (const item of orderItems) {
            const result = await Product.updateOne(
                { _id: item.product, stock: { $gte: item.quantity } },
                { $inc: { stock: -item.quantity } }
            );
            if (result.modifiedCount !== 1) {
                for (const rollback of deductedItems) {
                    await Product.updateOne({ _id: rollback.product }, { $inc: { stock: rollback.quantity } });
                }
                return res.status(409).send('Stock changed during checkout. Please try again.');
            }
            deductedItems.push({ product: item.product, quantity: item.quantity });
        }

        let order;
        try {
            order = await Order.create({
                user: req.session.user._id,
                orderNumber: generateOrderNumber(),
                items: orderItems,
                subtotal,
                shippingFee,
                totalAmount,
                paymentMethod,
                paymentStatus: paymentMethod === 'COD' ? 'pending' : 'paid',
                status: 'placed',
                shippingAddress: {
                    fullName,
                    phone,
                    line1,
                    line2: line2 || '',
                    city,
                    state,
                    pincode,
                    country: country || 'India'
                }
            });

            user.cart = [];
            await user.save();
        } catch (err) {
            for (const rollback of deductedItems) {
                await Product.updateOne({ _id: rollback.product }, { $inc: { stock: rollback.quantity } });
            }
            throw err;
        }

        await new Log({
            userId: req.session.user._id,
            action: 'order_placed'
        }).save();
        publish('orders:changed', {
            userId: String(req.session.user._id),
            orderId: String(order._id),
            action: 'order_placed'
        });

        return res.redirect(`/shop/orders/${order._id}`);
    } catch (err) {
        console.error('Place order error:', err);
        return res.status(500).send('Could not place order.');
    }
});

router.get('/orders', async (req, res) => {
    try {
        const [orders, user] = await Promise.all([
            Order.find({ user: req.session.user._id }).sort({ createdAt: -1 }).lean(),
            User.findById(req.session.user._id).select('cart wishlist')
        ]);

        const { cartCount } = buildCartMeta(user?.cart || []);
        const wishlistCount = (user?.wishlist || []).length;
        const summary = {
            total: orders.length,
            active: orders.filter(o => ['placed', 'processing', 'shipped'].includes(o.status)).length,
            delivered: orders.filter(o => o.status === 'delivered').length,
            cancelled: orders.filter(o => o.status === 'cancelled').length
        };

        res.render('orders', { orders, summary, cartCount, wishlistCount });
    } catch (err) {
        console.error('Orders page error:', err);
        return res.status(500).send('Could not load orders.');
    }
});

router.get('/orders/:id', async (req, res) => {
    try {
        const [order, user] = await Promise.all([
            Order.findOne({ _id: req.params.id, user: req.session.user._id }).lean(),
            User.findById(req.session.user._id).select('cart wishlist')
        ]);
        if (!order) return res.status(404).send('Order not found.');

        const { cartCount } = buildCartMeta(user?.cart || []);
        const wishlistCount = (user?.wishlist || []).length;
        return res.render('order-detail', { order, cartCount, wishlistCount });
    } catch (err) {
        console.error('Order detail error:', err);
        return res.status(500).send('Could not load order details.');
    }
});

router.post('/orders/:id/cancel', async (req, res) => {
    try {
        const order = await Order.findOne({ _id: req.params.id, user: req.session.user._id });
        if (!order) return res.status(404).send('Order not found.');
        if (!['placed', 'processing'].includes(order.status)) {
            return res.status(400).send('This order can no longer be cancelled.');
        }

        for (const item of order.items || []) {
            await Product.updateOne({ _id: item.product }, { $inc: { stock: Number(item.quantity || 0) } });
        }

        order.status = 'cancelled';
        order.cancelledAt = new Date();
        await order.save();

        await new Log({
            userId: req.session.user._id,
            action: 'order_cancelled'
        }).save();
        publish('orders:changed', {
            userId: String(req.session.user._id),
            orderId: String(order._id),
            action: 'order_cancelled'
        });

        return res.redirect(`/shop/orders/${order._id}`);
    } catch (err) {
        console.error('Order cancel error:', err);
        return res.status(500).send('Could not cancel order.');
    }
});

router.get('/product/:id', async (req, res) => {
    const product = await Product.findById(req.params.id);
    const newLog = new Log({
        userId: req.session.user ? req.session.user._id : null,
        productId: req.params.id,
        action: 'view'
    });
    await newLog.save();
    res.render('product-detail', { p: product });
});

module.exports = router;
