const express = require('express');
const bcrypt = require('bcryptjs');
const router = express.Router();
const User = require('../models/user');
const { publish } = require('../lib/realtime');

const BCRYPT_ROUNDS = 12;

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function escapeRegex(value) {
    return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getAdminSignupSecret() {
    return String(process.env.ADMIN_SECRET || 'MagniSecret2026');
}

function isAdminSecretValid(value) {
    return String(value || '').trim() === getAdminSignupSecret();
}

function buildSessionUser(user) {
    return {
        _id: user._id,
        fullName: user.fullName,
        username: user.username,
        email: user.email,
        role: user.role
    };
}

function isBcryptHash(value) {
    const raw = String(value || '');
    return raw.startsWith('$2a$') || raw.startsWith('$2b$') || raw.startsWith('$2y$');
}

router.get('/signup', (req, res) => res.render('signup'));

router.post('/signup', async (req, res) => {
    try {
        const {
            username,
            email,
            password,
            adminSecret,
            fullName,
            phone,
            line1,
            line2,
            city,
            state,
            pincode,
            country,
            q1,
            a1,
            q2,
            a2,
            q3,
            a3
        } = req.body;

        const trimmedUsername = String(username || '').trim();
        const normalizedEmail = normalizeEmail(email);
        const rawPassword = String(password || '');

        if (!trimmedUsername || !normalizedEmail || !rawPassword) {
            return res.status(400).send('Username, email, and password are required.');
        }
        if (rawPassword.length < 8) {
            return res.status(400).send('Password must be at least 8 characters.');
        }

        const assignedRole = isAdminSecretValid(adminSecret) ? 'admin' : 'customer';
        const passwordHash = await bcrypt.hash(rawPassword, BCRYPT_ROUNDS);

        const newUser = new User({
            username: trimmedUsername,
            email: normalizedEmail,
            password: passwordHash,
            fullName: (fullName || '').trim(),
            phone: (phone || '').trim(),
            address: {
                line1: (line1 || '').trim(),
                line2: (line2 || '').trim(),
                city: (city || '').trim(),
                state: (state || '').trim(),
                pincode: (pincode || '').trim(),
                country: (country || 'India').trim()
            },
            role: assignedRole,
            securityQuestions: [
                { question: q1, answer: a1 },
                { question: q2, answer: a2 },
                { question: q3, answer: a3 }
            ]
        });
        await newUser.save();
        publish('user:created', { userId: String(newUser._id), role: newUser.role });
        res.redirect('/login');
    } catch (err) {
        if (err && err.code === 11000) {
            return res.status(409).send('An account with this email already exists.');
        }
        res.status(500).send("Signup failed: " + err.message);
    }
});

router.get('/login', (req, res) => res.render('login'));

router.get('/logout', (req, res) => {
    req.session.destroy(() => {
        res.clearCookie('connect.sid');
        return res.redirect('/login');
    });
});

router.post('/login', async (req, res) => {
    try {
        const rawEmail = String(req.body.email || '').trim();
        const rawPassword = String(req.body.password || '');
        if (!rawEmail || !rawPassword) {
            return res.send("Invalid email or password.");
        }
        const user = await User.findOne({
            email: { $regex: `^${escapeRegex(rawEmail)}$`, $options: 'i' }
        });
        if (!user) {
            return res.send("Invalid email or password.");
        }

        let passwordOk = false;
        if (isBcryptHash(user.password)) {
            passwordOk = await bcrypt.compare(rawPassword, user.password);
        } else {
            // Backward compatibility for existing plaintext passwords, then migrate on successful login.
            passwordOk = rawPassword && rawPassword === String(user.password || '');
            if (passwordOk) {
                user.password = await bcrypt.hash(rawPassword, BCRYPT_ROUNDS);
                await user.save();
            }
        }

        if (!passwordOk) {
            return res.send("Invalid email or password.");
        }

        req.session.user = buildSessionUser(user);
        return res.redirect(user.role === 'admin' ? '/admin/dashboard' : '/shop');
    } catch (err) {
        console.error('Login error:', err);
        res.send("Invalid email or password.");
    }
});

module.exports = router;
