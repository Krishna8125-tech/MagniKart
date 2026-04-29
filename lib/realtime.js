const { EventEmitter } = require('events');

const stream = new EventEmitter();
stream.setMaxListeners(1000);

let sequence = 0;

function publish(eventType, payload) {
    sequence += 1;
    const event = {
        id: sequence,
        type: String(eventType || 'update'),
        payload: payload || {},
        timestamp: new Date().toISOString()
    };
    stream.emit('change', event);
}

function subscribe(handler) {
    if (typeof handler !== 'function') {
        return () => {};
    }
    stream.on('change', handler);
    return () => stream.off('change', handler);
}

module.exports = {
    publish,
    subscribe
};
