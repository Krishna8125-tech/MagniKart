const mongoose = require('mongoose');
const { connectToDatabase, getMongoUri } = require('./config/db');

async function run() {
    try {
        const info = await connectToDatabase();
        console.log(`Mongo URI Source: ${process.env.MONGODB_URI ? 'MONGODB_URI env' : 'default local URI'}`);
        console.log(`Connected Host: ${info.host}`);
        console.log(`Connected DB: ${info.dbName}`);
        console.log(`Mode: ${info.isLocal ? 'local' : 'shared'}`);
        if (info.isLocal) {
            console.log('Teammates will not share data on local mode. Set MONGODB_URI to a shared DB.');
        }
        console.log(`Effective URI: ${getMongoUri()}`);
    } catch (err) {
        console.error('Database check failed:', err.message);
        process.exitCode = 1;
    } finally {
        await mongoose.disconnect();
    }
}

run();
