const mongoose = require('mongoose');
const axios = require('axios');
const Product = require('./models/product');
const { getMongoUri } = require('./config/db');
const { fetchUsdInrRate, usdToInrPrice } = require('./lib/pricing');

const DEFAULT_TARGET = 500;
const DEFAULT_VERIFY_IMAGES = true;

function parseTarget() {
    const arg = process.argv.find(a => a.startsWith('--target='));
    const raw = arg ? arg.split('=')[1] : String(DEFAULT_TARGET);
    const target = Number.parseInt(raw, 10);
    return Number.isFinite(target) && target > 0 ? target : DEFAULT_TARGET;
}

function parseVerifyImages() {
    const arg = process.argv.find(a => a.startsWith('--verify-images='));
    if (!arg) return DEFAULT_VERIFY_IMAGES;
    const raw = String(arg.split('=')[1] || '').toLowerCase();
    if (raw === 'false' || raw === '0' || raw === 'no') return false;
    return true;
}

function toTitleCase(value) {
    return String(value || '')
        .toLowerCase()
        .split(/[\s-]+/)
        .filter(Boolean)
        .map(part => part[0].toUpperCase() + part.slice(1))
        .join(' ');
}

function normalizeText(value) {
    return String(value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeCategory(value, fallback) {
    const raw = normalizeText(value || fallback || 'general');
    return raw.toLowerCase().replace(/\s+/g, '-');
}

function isImageUrl(url) {
    if (!/^https?:\/\//i.test(url)) return false;
    const lower = url.toLowerCase();
    if (lower.includes('placeholder')) return false;
    if (lower.includes('default')) return false;
    return true;
}

async function isImageReachable(url) {
    if (!isImageUrl(url)) return false;

    try {
        const response = await axios.get(url, {
            timeout: 10000,
            maxRedirects: 5,
            responseType: 'stream',
            validateStatus: () => true
        });

        const ok = response.status >= 200 && response.status < 400;
        if (response.data && typeof response.data.destroy === 'function') {
            response.data.destroy();
        }
        return ok;
    } catch (_) {
        return false;
    }
}

async function filterReachableImages(products) {
    const cache = new Map();
    const accepted = [];
    const concurrency = 20;
    let index = 0;

    async function worker() {
        while (index < products.length) {
            const i = index++;
            const product = products[i];
            const image = product.image;

            if (!cache.has(image)) {
                cache.set(image, await isImageReachable(image));
            }

            if (cache.get(image)) {
                accepted.push(product);
            }
        }
    }

    await Promise.all(Array.from({ length: concurrency }, worker));
    return accepted;
}

function deterministicStock(seed) {
    const text = String(seed || '');
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
        hash = (hash * 31 + text.charCodeAt(i)) % 100000;
    }
    return 12 + (hash % 84);
}

function mapDummyJsonProduct(item, usdInrRate) {
    const name = normalizeText(item.title);
    const description = normalizeText(item.description);
    const image = normalizeText(item.thumbnail || (Array.isArray(item.images) ? item.images[0] : ''));
    const category = normalizeCategory(item.category, 'misc');
    const price = usdToInrPrice(item.price, usdInrRate, category);
    const stock = Number(item.stock);

    return {
        source: 'dummyjson',
        name,
        description,
        image,
        category,
        price,
        stock: Number.isFinite(stock) && stock > 0 ? stock : deterministicStock(name)
    };
}

function mapFakeStoreProduct(item, usdInrRate) {
    const name = normalizeText(item.title);
    const description = normalizeText(item.description);
    const image = normalizeText(item.image);
    const category = normalizeCategory(item.category, 'misc');
    const price = usdToInrPrice(item.price, usdInrRate, category);
    const stock = deterministicStock(name);

    return {
        source: 'fakestoreapi',
        name,
        description,
        image,
        category,
        price,
        stock
    };
}

function mapMakeupProduct(item, usdInrRate) {
    const productType = normalizeCategory(item.product_type, 'makeup');
    const category = `beauty-${productType}`;
    const brand = normalizeText(item.brand);
    const baseName = normalizeText(item.name);
    const name = brand ? `${toTitleCase(brand)} ${baseName}` : baseName;
    const description = normalizeText(item.description);
    const image = normalizeText(item.image_link);
    const price = usdToInrPrice(item.price, usdInrRate, category);
    const stock = deterministicStock(`${name}:${category}`);

    return {
        source: 'makeup-api',
        name,
        description,
        image,
        category,
        price,
        stock
    };
}

function isQualityProduct(product) {
    if (!product) return false;
    if (!product.name || product.name.length < 2) return false;
    if (!Number.isFinite(product.price) || product.price <= 0) return false;
    if (!product.category || product.category.length < 2) return false;
    return true;
}

function isInsertQualityProduct(product) {
    if (!isQualityProduct(product)) return false;
    if (!product.name || product.name.length < 4) return false;
    if (!product.description || product.description.length < 20) return false;
    if (!isImageUrl(product.image)) return false;
    if (!Number.isFinite(product.stock) || product.stock <= 0) return false;
    return true;
}

function uniqueKey(product) {
    return `${product.name.toLowerCase()}|${product.category.toLowerCase()}`;
}

function interleaveByCategory(products) {
    const buckets = new Map();
    for (const product of products) {
        const key = product.category;
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(product);
    }

    const categories = Array.from(buckets.keys()).sort();
    const merged = [];
    let added = true;

    while (added) {
        added = false;
        for (const category of categories) {
            const list = buckets.get(category);
            if (list && list.length) {
                merged.push(list.shift());
                added = true;
            }
        }
    }

    return merged;
}

async function fetchDummyJsonProducts(usdInrRate) {
    const result = [];
    let skip = 0;
    const limit = 100;

    while (true) {
        const response = await axios.get(`https://dummyjson.com/products?limit=${limit}&skip=${skip}`);
        const rows = Array.isArray(response.data.products) ? response.data.products : [];
        if (!rows.length) break;
        result.push(...rows.map((item) => mapDummyJsonProduct(item, usdInrRate)));
        skip += rows.length;
        if (skip >= Number(response.data.total || 0)) break;
    }

    return result;
}

async function fetchFakeStoreProducts(usdInrRate) {
    const response = await axios.get('https://fakestoreapi.com/products');
    const rows = Array.isArray(response.data) ? response.data : [];
    return rows.map((item) => mapFakeStoreProduct(item, usdInrRate));
}

async function fetchMakeupProducts(usdInrRate) {
    const response = await axios.get('https://makeup-api.herokuapp.com/api/v1/products.json');
    const rows = Array.isArray(response.data) ? response.data : [];
    return rows.map((item) => mapMakeupProduct(item, usdInrRate));
}

async function syncProducts() {
    const target = parseTarget();
    const verifyImages = parseVerifyImages();
    console.log(`Target product count: ${target}`);
    console.log(`Verify image URLs: ${verifyImages}`);
    const usdInrRate = await fetchUsdInrRate();
    console.log(`Using USD/INR rate: ${usdInrRate}`);

    await mongoose.connect(getMongoUri());

    const currentCount = await Product.countDocuments();

    const [dummyProducts, fakeStoreProducts, makeupProducts] = await Promise.all([
        fetchDummyJsonProducts(usdInrRate),
        fetchFakeStoreProducts(usdInrRate),
        fetchMakeupProducts(usdInrRate)
    ]);

    const combined = [...dummyProducts, ...fakeStoreProducts, ...makeupProducts];
    const quality = combined.filter(isQualityProduct);
    const insertQuality = combined.filter(isInsertQualityProduct);
    const qualityWithReachableImages = verifyImages
        ? await filterReachableImages(insertQuality)
        : insertQuality;

    const existingRows = await Product.find().select('_id name category').lean();
    const existingByKey = new Map();
    const existingByName = new Map();

    for (const row of existingRows) {
        const rowName = normalizeText(row.name);
        const rowCategory = normalizeCategory(row.category, 'general');
        const rowKey = uniqueKey({ name: rowName, category: rowCategory });
        const rowLowName = rowName.toLowerCase();
        if (!existingByKey.has(rowKey)) existingByKey.set(rowKey, row);
        if (!existingByName.has(rowLowName)) existingByName.set(rowLowName, row);
    }

    const stagedExistingIds = new Set();
    const updateOps = [];

    for (const item of interleaveByCategory(quality)) {
        const key = uniqueKey(item);
        const lowName = item.name.toLowerCase();
        const existing = existingByKey.get(key) || existingByName.get(lowName);
        if (!existing?._id) continue;

        const id = String(existing._id);
        if (stagedExistingIds.has(id)) continue;
        stagedExistingIds.add(id);

        updateOps.push({
            updateOne: {
                filter: { _id: existing._id },
                update: { $set: { price: Number(item.price) } }
            }
        });
    }

    const candidatesForInsert = [];
    const stagedInsertKeys = new Set(existingByKey.keys());
    const stagedInsertNames = new Set(existingByName.keys());
    for (const item of interleaveByCategory(qualityWithReachableImages)) {
        const key = uniqueKey(item);
        const lowName = item.name.toLowerCase();
        if (stagedInsertKeys.has(key) || stagedInsertNames.has(lowName)) continue;
        stagedInsertKeys.add(key);
        stagedInsertNames.add(lowName);
        candidatesForInsert.push({
            name: item.name,
            price: Number(item.price),
            description: item.description,
            image: item.image,
            stock: Number(item.stock),
            category: item.category
        });
    }

    let updated = 0;
    let matched = 0;
    if (updateOps.length) {
        const updateResult = await Product.bulkWrite(updateOps, { ordered: false });
        matched = Number(updateResult.matchedCount || 0);
        updated = Number(updateResult.modifiedCount || 0);
    }

    const need = Math.max(target - currentCount, 0);
    const toInsert = candidatesForInsert.slice(0, need);

    if (toInsert.length) {
        await Product.insertMany(toInsert, { ordered: false });
    }

    const finalCount = await Product.countDocuments();
    console.log(`Fetched total candidates: ${combined.length}`);
    console.log(`Price-valid candidates: ${quality.length}`);
    console.log(`Insert-quality candidates: ${insertQuality.length}`);
    if (verifyImages) {
        console.log(`Reachable-image candidates: ${qualityWithReachableImages.length}`);
    }
    console.log(`Price updates matched: ${matched}`);
    console.log(`Updated existing products: ${updated}`);
    console.log(`Inserted: ${toInsert.length}`);
    console.log(`Final product count: ${finalCount}`);

    if (!toInsert.length && currentCount < target) {
        console.log('No new quality products available to insert.');
    }

    if (currentCount < target && finalCount < target) {
        console.log(`Could not reach target ${target}. Added all available quality products.`);
    }

    await mongoose.disconnect();
}

syncProducts().catch(async (err) => {
    console.error('Product sync failed:', err.message);
    try {
        await mongoose.disconnect();
    } catch (_) {
        // ignore disconnect errors
    }
    process.exit(1);
});
