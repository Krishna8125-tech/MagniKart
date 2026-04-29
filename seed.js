const mongoose = require('mongoose');
const axios = require('axios');
const Product = require('./models/product');
const { getMongoUri } = require('./config/db');
const { fetchUsdInrRate, usdToInrPrice } = require('./lib/pricing');

async function seedDatabase() {
    await mongoose.connect(getMongoUri());
    const usdInrRate = await fetchUsdInrRate();
    console.log(`Using USD/INR rate: ${usdInrRate}`);

    const response = await axios.get('https://dummyjson.com/products?limit=100');
    const mappedProducts = response.data.products.map((item) => {
        const category = item.category;
        return {
            name: item.title,
            price: usdToInrPrice(item.price, usdInrRate, category),
            description: item.description,
            image: item.thumbnail,
            category,
            stock: item.stock
        };
    });

    const operations = mappedProducts.map((item) => ({
        updateOne: {
            filter: { name: item.name },
            update: { $set: item },
            upsert: true
        }
    }));

    const result = await Product.bulkWrite(operations, { ordered: false });
    console.log(
        `Seed sync complete. Inserted: ${Number(result.upsertedCount || 0)}, Updated: ${Number(result.modifiedCount || 0)}`
    );

    await mongoose.disconnect();
}

seedDatabase().catch(async (err) => {
    console.error('Seed sync failed:', err.message);
    try {
        await mongoose.disconnect();
    } catch (_) {
        // ignore disconnect errors
    }
    process.exit(1);
});
