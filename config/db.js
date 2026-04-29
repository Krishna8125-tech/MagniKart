const mongoose = require('mongoose');

const DEFAULT_MONGODB_URI = 'mongodb://127.0.0.1:27017/magnicart';

function isPlaceholderMongoUri(uri) {
    const value = String(uri || '').toLowerCase();
    if (!value) return false;

    // Common placeholder markers from copied Atlas examples.
    return value.includes('cluster0.abcd123.mongodb.net')
        || value.includes('<password>')
        || value.includes('<db_password>')
        || value.includes('<username>')
        || value.includes('yourusername')
        || value.includes('your-password')
        || value.includes('yourpassword');
}

function getMongoUri() {
    const raw = String(process.env.MONGODB_URI || '').trim();
    if (!raw) return DEFAULT_MONGODB_URI;

    if (isPlaceholderMongoUri(raw)) {
        console.warn('MONGODB_URI looks like a placeholder value. Falling back to local MongoDB URI.');
        return DEFAULT_MONGODB_URI;
    }

    return raw;
}

function isLocalMongoConnection(host) {
    const value = String(host || '').toLowerCase();
    return value === '127.0.0.1' || value === 'localhost' || value === '::1';
}

async function connectToDatabase() {
    const mongoUri = getMongoUri();
    await mongoose.connect(mongoUri);

    const connection = mongoose.connection;
    return {
        host: connection.host || '',
        dbName: connection.name || '',
        isLocal: isLocalMongoConnection(connection.host)
    };
}

module.exports = {
    DEFAULT_MONGODB_URI,
    connectToDatabase,
    getMongoUri,
    isLocalMongoConnection,
    isPlaceholderMongoUri
};
