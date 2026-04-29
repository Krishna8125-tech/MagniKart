const mongoose = require('mongoose');
const axios = require('axios');
const Product = require('./models/product');
const { getMongoUri } = require('./config/db');
const { fetchUsdInrRate, usdToInrPrice } = require('./lib/pricing');

const womenCategories = [
    'womens-dresses',
    'womens-shoes',
    'womens-bags',
    'womens-jewellery',
    'womens-watches'
];

// Previously inserted products that used generic placeholder images.
const legacyWomenProductNames = [
    'Women Floral Kurti Set',
    'Women Silk Blend Saree',
    'Women Casual Cotton Top',
    'Women Slim Fit Jeans',
    'Women Running Shoes',
    'Women Block Heels',
    'Women Tote Handbag',
    'Women Crossbody Sling Bag',
    'Women Analog Watch Rose Gold',
    'Women Pearl Drop Earrings',
    'Women Daily Skincare Combo',
    'Women Matte Lipstick Set'
];

async function fetchWomenProducts(usdInrRate) {
    const results = await Promise.all(
        womenCategories.map(async (category) => {
            const response = await axios.get(
                `https://dummyjson.com/products/category/${category}?limit=30`
            );
            return response.data.products || [];
        })
    );

    return results.flat().map((item) => {
        const category = item.category || 'womens-fashion';
        return {
            name: item.title,
            price: usdToInrPrice(item.price, usdInrRate, category),
            description: item.description || '',
            image: item.thumbnail || (Array.isArray(item.images) ? item.images[0] : '') || '',
            stock: Number(item.stock || 0),
            category
        };
    });
}

async function addProducts() {
    await mongoose.connect(getMongoUri());
    const usdInrRate = await fetchUsdInrRate();
    console.log(`Using USD/INR rate: ${usdInrRate}`);

    const removed = await Product.deleteMany({ name: { $in: legacyWomenProductNames } });
    if (removed.deletedCount) {
        console.log(`Removed ${removed.deletedCount} legacy women products with mismatched images.`);
    }

    const fetchedProducts = await fetchWomenProducts(usdInrRate);
    if (!fetchedProducts.length) {
        console.log('No women products fetched from source.');
        await mongoose.disconnect();
        return;
    }

    const ops = fetchedProducts.map((product) => ({
        updateOne: {
            filter: { name: product.name },
            update: { $set: product },
            upsert: true
        }
    }));

    const result = await Product.bulkWrite(ops, { ordered: false });
    const inserted = Number(result.upsertedCount || 0);
    const updated = Number(result.modifiedCount || 0);

    console.log(`Women products synced. Inserted: ${inserted}, Updated: ${updated}.`);
    await mongoose.disconnect();
}

addProducts().catch(async (err) => {
    console.error('Failed to sync women products:', err.message);
    try {
        await mongoose.disconnect();
    } catch (_) {
        // ignore disconnect errors
    }
    process.exit(1);
});
