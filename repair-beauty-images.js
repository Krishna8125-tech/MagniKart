const mongoose = require('mongoose');
const axios = require('axios');
const Product = require('./models/product');
const { getMongoUri } = require('./config/db');
const { fetchUsdInrRate, usdToInrPrice } = require('./lib/pricing');

function normalizeText(value) {
    return String(value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function normalizeCategory(value, fallback) {
    const raw = normalizeText(value || fallback || 'beauty');
    return raw.toLowerCase().replace(/\s+/g, '-');
}

function isImageUrl(url) {
    if (!/^https?:\/\//i.test(String(url || ''))) return false;
    const lower = String(url).toLowerCase();
    if (lower.includes('placeholder')) return false;
    if (lower.includes('default')) return false;
    return true;
}

function deterministicStock(seed) {
    const text = String(seed || '');
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
        hash = (hash * 31 + text.charCodeAt(i)) % 100000;
    }
    return 12 + (hash % 84);
}

async function checkImageReachable(url) {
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

async function filterReachableProducts(products) {
    const cache = new Map();
    const result = [];
    const concurrency = 20;
    let index = 0;

    async function worker() {
        while (index < products.length) {
            const i = index++;
            const product = products[i];
            const image = product.image;

            if (!cache.has(image)) {
                cache.set(image, await checkImageReachable(image));
            }

            if (cache.get(image)) {
                result.push(product);
            }
        }
    }

    await Promise.all(Array.from({ length: concurrency }, worker));
    return result;
}

function mapMakeupProduct(item, usdInrRate) {
    const productType = normalizeCategory(item.product_type, 'makeup');
    const category = `beauty-${productType}`;
    const brand = normalizeText(item.brand);
    const baseName = normalizeText(item.name);
    const name = brand ? `${brand} ${baseName}` : baseName;
    const description = normalizeText(item.description);
    const image = normalizeText(item.image_link);
    const price = usdToInrPrice(item.price, usdInrRate, category);
    const stock = deterministicStock(`${name}:${category}`);

    return {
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
    if (!product.name || product.name.length < 4) return false;
    if (!product.description || product.description.length < 20) return false;
    if (!Number.isFinite(product.price) || product.price <= 0) return false;
    if (!Number.isFinite(product.stock) || product.stock <= 0) return false;
    if (!product.category || !product.category.startsWith('beauty-')) return false;
    if (!isImageUrl(product.image)) return false;
    return true;
}

function keyFor(product) {
    return `${product.name.toLowerCase()}|${product.category.toLowerCase()}`;
}

async function repairBeautyImages() {
    await mongoose.connect(getMongoUri());
    const usdInrRate = await fetchUsdInrRate();
    console.log(`Using USD/INR rate: ${usdInrRate}`);

    const beautyProducts = await Product.find({ category: { $regex: '^beauty-' } })
        .select('_id name category image description price stock')
        .lean();

    const reachable = await filterReachableProducts(beautyProducts);
    const reachableKey = new Set(reachable.map(p => String(p._id)));
    const broken = beautyProducts.filter(p => !reachableKey.has(String(p._id)));

    if (!broken.length) {
        console.log('No broken beauty image links found.');
        await mongoose.disconnect();
        return;
    }

    const totalBefore = await Product.countDocuments();
    await Product.deleteMany({ _id: { $in: broken.map(p => p._id) } });
    console.log(`Removed broken beauty products: ${broken.length}`);

    const existingRows = await Product.find().select('name category').lean();
    const existingKeys = new Set(existingRows.map(row => keyFor({
        name: normalizeText(row.name),
        category: normalizeCategory(row.category, 'general')
    })));
    const existingNames = new Set(existingRows.map(row => normalizeText(row.name).toLowerCase()));

    const makeupResponse = await axios.get('https://makeup-api.herokuapp.com/api/v1/products.json');
    const makeupRows = Array.isArray(makeupResponse.data) ? makeupResponse.data : [];

    const mapped = makeupRows
        .map((item) => mapMakeupProduct(item, usdInrRate))
        .filter(isQualityProduct);
    const reachableCandidates = await filterReachableProducts(mapped);

    const replacements = [];
    for (const product of reachableCandidates) {
        const lowName = product.name.toLowerCase();
        const key = keyFor(product);
        if (existingKeys.has(key)) continue;
        if (existingNames.has(lowName)) continue;
        if (replacements.some(p => p.name.toLowerCase() === lowName || keyFor(p) === key)) continue;
        replacements.push(product);
        if (replacements.length >= broken.length) break;
    }

    if (replacements.length) {
        await Product.insertMany(replacements, { ordered: false });
    }

    const totalAfter = await Product.countDocuments();
    console.log(`Added replacement beauty products: ${replacements.length}`);
    console.log(`Total products before: ${totalBefore}`);
    console.log(`Total products after: ${totalAfter}`);
}

repairBeautyImages().catch(async (err) => {
    console.error('Repair failed:', err.message);
    try {
        await mongoose.disconnect();
    } catch (_) {
        // ignore disconnect errors
    }
    process.exit(1);
});
