const express = require('express');
const session = require('express-session');
const path = require('path');
const { connectToDatabase } = require('./config/db');
const User = require('./models/user');

const app = express();

// Settings & Middleware
app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
const sessionSecret = process.env.SESSION_SECRET || 'magenta-secret-key-change-me';
if (!process.env.SESSION_SECRET) {
    console.warn('SESSION_SECRET is not set. Configure it in production.');
}
app.use(session({
    secret: sessionSecret,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
        maxAge: 1000 * 60 * 60 * 24 * 7
    }
}));
app.use(async (req, res, next) => {
    let sessionUser = req.session && req.session.user ? req.session.user : null;

    if (
        sessionUser
        && sessionUser._id
        && !sessionUser.fullName
        && !sessionUser.username
        && !sessionUser.email
    ) {
        try {
            const freshUser = await User.findById(sessionUser._id)
                .select('fullName username email role')
                .lean();
            if (freshUser) {
                sessionUser = {
                    ...sessionUser,
                    fullName: String(freshUser.fullName || '').trim(),
                    username: String(freshUser.username || '').trim(),
                    email: String(freshUser.email || '').trim(),
                    role: String(sessionUser.role || freshUser.role || '').trim()
                };
                req.session.user = sessionUser;
            }
        } catch (err) {
            console.error('Session user hydration failed:', err);
        }
    }

    const rawName = sessionUser
        ? (sessionUser.fullName || sessionUser.username || sessionUser.email)
        : '';
    res.locals.currentUser = sessionUser;
    res.locals.greetingName = rawName ? String(rawName).trim() : '';
    next();
});

// Routes
const shopRoutes = require('./routes/shop');
const authRoutes = require('./routes/auth');
const adminRoutes = require('./routes/admin');
const resetRoutes = require('./routes/reset');

app.use(authRoutes);
app.get('/logout', (req, res) => {
    if (!req.session) return res.redirect('/login');
    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        return res.redirect('/login');
    });
});
app.get('/', (req, res) => {
    return res.redirect('/login');
});
app.use('/shop', shopRoutes);
app.use('/admin', adminRoutes);
app.use('/password', resetRoutes);

async function startServer() {
    try {
        const info = await connectToDatabase();
        console.log(`Connected to MongoDB (${info.host}/${info.dbName})... OK`);
        app.listen(3030, () => console.log('Server running at http://localhost:3030'));
    } catch (err) {
        console.error('Database connection error:', err);
        process.exit(1);
    }
}

startServer();
