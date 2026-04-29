const axios = require('axios');

const FALLBACK_USD_INR = 83;

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function categoryBand(categoryInput) {
    const category = String(categoryInput || '').toLowerCase();

    if (/(grocery|groceries|food|beverage)/.test(category)) {
        return { min: 40, max: 600, step: 10 };
    }

    if (/(beauty|makeup|skin|fragrance|perfume)/.test(category)) {
        return { min: 120, max: 3500, step: 10 };
    }

    if (/(electronic|laptop|smartphone|mobile|tablet|camera|audio|gaming)/.test(category)) {
        return { min: 2500, max: 90000, step: 100 };
    }

    if (/(vehicle|car|motorcycle|automotive)/.test(category)) {
        return { min: 60000, max: 450000, step: 1000 };
    }

    if (/(watch|jewellery|jewelry|shoe|dress|shirt|top|bag|fashion|clothing)/.test(category)) {
        return { min: 299, max: 12000, step: 50 };
    }

    if (/(home|kitchen|furniture|decor|decoration)/.test(category)) {
        return { min: 250, max: 25000, step: 50 };
    }

    return { min: 150, max: 30000, step: 50 };
}

async function fetchUsdInrRate() {
    const sources = [
        'https://api.frankfurter.app/latest?from=USD&to=INR',
        'https://open.er-api.com/v6/latest/USD'
    ];

    for (const url of sources) {
        try {
            const response = await axios.get(url, {
                timeout: 10000,
                validateStatus: () => true
            });

            if (response.status < 200 || response.status >= 300) {
                continue;
            }

            const inrFromFrankfurter = Number(response.data?.rates?.INR);
            if (Number.isFinite(inrFromFrankfurter) && inrFromFrankfurter > 0) {
                return inrFromFrankfurter;
            }

            const inrFromErApi = Number(response.data?.rates?.INR);
            if (Number.isFinite(inrFromErApi) && inrFromErApi > 0) {
                return inrFromErApi;
            }
        } catch (_) {
            // try the next source
        }
    }

    return FALLBACK_USD_INR;
}

function usdToInrPrice(rawUsdPrice, usdInrRate, categoryInput) {
    const usdPrice = Number(rawUsdPrice);
    const rate = Number(usdInrRate);
    const band = categoryBand(categoryInput);

    if (!Number.isFinite(usdPrice) || usdPrice <= 0) return 0;
    if (!Number.isFinite(rate) || rate <= 0) {
        const fallbackPrice = usdPrice * 42;
        const cappedFallback = clamp(fallbackPrice, band.min, band.max);
        return Math.round(cappedFallback / band.step) * band.step;
    }

    // Blend live FX into an affordability-adjusted market rate for India.
    const effectiveRate = clamp(rate * 0.46, 35, 48);
    const marketAdjusted = usdPrice * effectiveRate * 1.05;
    const capped = clamp(marketAdjusted, band.min, band.max);

    return Math.round(capped / band.step) * band.step;
}

module.exports = {
    fetchUsdInrRate,
    usdToInrPrice
};
