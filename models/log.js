const mongoose = require('mongoose');
const logSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
    action: String,
    timestamp: { type: Date, default: Date.now }
});
module.exports = mongoose.model('Log', logSchema);